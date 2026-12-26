import { ServiceError } from '@/services/shared/errors'
import {
  discoveryRegistryState,
  revalidateQualityJourneyDiscovery,
  retryQualityJourneyDiscovery,
} from './quality-journey-discovery-service'
import {
  assertManagedJourneyProviderQuiescent,
  assertNoManagedWorkerReservation,
} from './quality-journey-provider-recovery'
import { missingDesignCoverage, coverageCriteria } from '@/lib/quality-journey/requirement-coverage'
import { observeJourney, type ObserverProbe } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { readPublicExamples } from './journey-public-examples'
import { automaticChecks, searchDesign, ambiguousTargets } from './journey-design-automatic'
import { checkCriteria, readCriteriaCheck } from './journey-design-preflight'
import { pendingBrowserPage, saveBrowserRecord, currentBrowserPreview } from './analysis-browser-grant'
import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { hashAnalysisCharter, hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { designerCommandSchema, type DesignerCommand, type DesignerView } from '@/lib/quality-journey/designer'
import { assertCurrentCoordinatorSession } from './quality-journey-coordinator-session'
import { logManagedJourney } from './app-managed-journey-log'
import {
  blocked,
  canTestOutcome,
  readVerifiedDesign,
  checkpoint,
  designContext,
  frozenSchema,
  planSchema,
  type DesignPlan,
  type RunScope,
} from './journey-design-knowledge'
import { designOutcome, retryableInspectionReasons } from './journey-design-outcomes'
import { pendingInteraction, runDesignInspection } from './journey-design-inspection'
import type { ObserverObservation, ObserverCheck } from './journey-observer-contract'

type Scope = { journeyId: string; targetProjectId: string }
type Db = Prisma.TransactionClient
type Request = Scope & { expectedStateHash: string; version: number; command: DesignerCommand }

async function load(scope: Scope, tx: Db) {
  const design = await tx.journeyDesign.findFirst({
    where: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId },
    include: {
      journey: {
        include: {
          currentCoordinatorSession: true,
          activeDiscoveryRevision: {
            include: { analysisRevision: { include: { artifact: true } }, analysisDecision: true, scoutWorkItem: true },
          },
        },
      },
    },
  })
  if (!design) return null
  const journey = design.journey
  const revision = journey.activeDiscoveryRevision
  const frozen = revision ? frozenSchema.parse(JSON.parse(revision.scoutScopeJson)) : null
  const charter = revision ? JSON.parse(revision.analysisRevision.artifact.artifactJson) : null
  if (
    design.contractVersion !== 1 ||
    (revision &&
      (revision.journeyId !== journey.id ||
        revision.targetProjectId !== journey.targetProjectId ||
        revision.analysisDecision.decision !== 'APPROVED' ||
        revision.analysisRevisionContentHash !== hashAnalysisCharter(charter)))
  )
    blocked()
  const requirements: { id: string; label: string }[] = (charter?.requirements ?? []).map(
    (r: { requirementId: string; statement: string }) => ({ id: r.requirementId, label: r.statement }),
  )
  const plan =
    // WAITING still holds the prior plan during a corrected example lookup.
    // Binding the new read to its revision must not reactivate stale pins.
    design.status !== 'WAITING' && design.planJson && revision?.id === design.discoveryRevisionId
      ? planSchema.parse(JSON.parse(design.planJson))
      : null
  return { design, journey, revision, requirements, plan, frozen, charter }
}

type Current = NonNullable<Awaited<ReturnType<typeof load>>>
// Keep request consent out of the plan, browser access grant and replay bindings.
// The only way to use it is to consume this open finding in the reservation transaction.
async function pendingEffect(tx: Db, scope: Scope, current: Current) {
  const { design, journey, plan, revision } = current
  if (
    !plan ||
    !revision ||
    !design.environmentId ||
    design.status !== 'QUESTIONS' ||
    design.pendingOperation ||
    plan.approval !== revision.analysisApprovalContentHash ||
    revision.cycleId !== journey.activeCycleId
  )
    return
  const where = { ...scope, discoveryRevisionId: revision.id }
  const question = await tx.journeyDesignQuestion.findFirst({
    where: { ...where, open: true, reason: 'ACTION_PERMISSION_REQUIRED' },
    orderBy: { id: 'asc' },
  })
  if (!question) return
  const probe = plan.probes.find(p => p.id === question.probeId)
  if (!probe || !probe.fieldName || !['activate', 'type'].includes(probe.kind)) return
  const row = await tx.journeyVerification.findFirst({
    where: {
      ...where,
      id: question.verificationId,
      probeId: probe.id,
      probeHash: hash(probe),
      scopeHash: design.scopeHash!,
      status: 'PERMISSION',
      reason: question.reason,
    },
  })
  if (!row) return
  const check: ObserverCheck = JSON.parse(row.resultJson)
  const effect = check.effect
  if (!effect || check.probeId !== probe.id || check.status !== row.status || check.reason !== row.reason) return
  const { origin, scopeHash } = await designContext(journey, revision, design.environmentId, tx)
  if (scopeHash !== design.scopeHash) blocked()
  const label =
    probe.kind === 'activate'
      ? 'Click “' + probe.fieldName + '”'
      : 'Type “' + probe.query + '” in “' + probe.fieldName + '”'
  const binding = hash({
    kind: 'single-request-v1',
    scope,
    scopeHash,
    revision: revision.id,
    version: design.version,
    verification: row.id,
    approval: plan.approval,
    probe,
    effect,
  })
  const request = await pendingBrowserPage(tx, scope, journey, probe.route, { label, binding })
  if (!request || request.page !== origin + probe.route) blocked()
  return {
    permission: {
      ...request,
      once: effect.method + ' ' + origin + effect.path + (effect.includesInput ? ' with the text above' : ''),
    },
    grant: { probeId: probe.id, digest: effect.digest },
  }
}

// A corrected assignment after a local runtime upgrade needs new operation
// bindings. Reuse only the approved inputs. Observations stay on their original revision.
export async function refreshRejectedSearchDesign(
  scope: Scope,
  binding: import('./quality-journey-coordinator-session').CoordinatorSessionBinding,
  tx: Db,
) {
  const current = await load(scope, tx)
  if (!current) blocked()
  const { journey, design, revision, plan } = current
  if (
    journey.stage !== 'DISCOVERY' ||
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    !revision ||
    revision.status !== 'COMPLETED' ||
    !design.runId ||
    !design.environmentId ||
    !plan?.allowSearch ||
    !plan.loadResources ||
    plan.recheck ||
    plan.originalPins ||
    plan.probes.some(p => !['search', 'empty'].includes(p.kind) || p.detailRoute) ||
    !(await readVerifiedDesign({ ...scope, discoveryRevisionId: revision.id }, tx)) ||
    (await discoveryRegistryState(revision, tx)) !== 'RUNTIME_CHANGED'
  )
    blocked()
  await assertNoManagedWorkerReservation(scope, tx)
  await assertManagedJourneyProviderQuiescent(scope, tx)
  const { discoveryRevision: fresh } = await retryQualityJourneyDiscovery(
    {
      ...scope,
      expectedActiveDiscoveryRevisionId: revision.id,
      idempotencyKey: 'design-correction:' + revision.id,
      reason: 'Recheck the approved public searches with current operations before correcting scenario coverage.',
    },
    tx,
    binding,
  )
  if (
    fresh.scoutScopeJson !== revision.scoutScopeJson ||
    fresh.analysisDecisionId !== revision.analysisDecisionId ||
    fresh.analysisApprovalContentHash !== revision.analysisApprovalContentHash
  )
    blocked()
  await checkpoint(
    tx,
    { ...scope, discoveryRevisionId: revision.id, runId: design.runId },
    'refresh_rejected_design',
    'SUPERSEDED',
    { successor: fresh.id, planHash: hash(plan), environmentId: design.environmentId },
  )
  await tx.journeyDesign.update({
    where: { journeyId: scope.journeyId, version: design.version },
    data: { status: 'WAITING', version: { increment: 1 } },
  })
  return (await tx.qualityJourney.findUniqueOrThrow({ where: { id: scope.journeyId }, select: { stateHash: true } }))
    .stateHash
}

async function refreshedSearchInputs(tx: Db, scope: Scope, { design, revision }: Current) {
  if (
    !revision ||
    !revision.predecessorRevisionId ||
    design.status !== 'WAITING' ||
    !design.planJson ||
    !design.runId ||
    !design.environmentId ||
    design.discoveryRevisionId !== revision.predecessorRevisionId
  )
    return
  const plan = planSchema.parse(JSON.parse(design.planJson))
  if (plan.approval !== revision.analysisApprovalContentHash) blocked()
  const seal = await tx.journeyDesignCheckpoint.findFirst({
    where: {
      ...scope,
      discoveryRevisionId: revision.predecessorRevisionId,
      runId: design.runId,
      operation: 'refresh_rejected_design',
      status: 'SUPERSEDED',
      detailJson: json({ successor: revision.id, planHash: hash(plan), environmentId: design.environmentId }),
    },
  })
  // Recompute public data and case selection from the approved charter after
  // a runtime correction. A stale plan can lack newly supported interactions.
  if (seal && plan.probes.every(p => p.dataRule?.source === 'public')) return
  if (seal)
    return {
      type: 'authorize' as const,
      environmentId: design.environmentId,
      allowSearch: true,
      loadResources: true as const,
      probes: plan.probes,
    }
}

async function designAccess(
  tx: Db,
  scope: Scope,
  current: Current,
  preview: Awaited<ReturnType<typeof currentBrowserPreview>>,
) {
  const { journey, plan, frozen, requirements } = current
  const environments =
    frozen?.environmentBindings
      .filter(b => b.discoveryAuthTransitPolicyJson === null)
      .map(b => ({ id: b.environmentId, origin: b.targetOrigin })) ?? []
  const automatic =
    !plan && frozen && journey.stage === 'DISCOVERY'
      ? ((await refreshedSearchInputs(tx, scope, current)) ??
        automaticChecks(preview, frozen.routes, environments, requirements, current.charter))
      : undefined
  const search =
    !plan && frozen && journey.stage === 'DISCOVERY' && !automatic
      ? searchDesign(preview, frozen.routes, environments, current.charter)
      : undefined
  const candidates =
    !plan && !automatic && !search && frozen && journey.stage === 'DISCOVERY'
      ? ambiguousTargets(preview, frozen.routes, environments, requirements, current.charter)
      : undefined
  const choices = candidates?.plans.map(({ label, plan: selection }) => ({
    label,
    plan: selection,
    fingerprint: hash({ scope, approval: current.revision?.analysisApprovalContentHash, selection }),
  }))
  const route =
    candidates?.route ??
    plan?.probes[0]?.route ??
    automatic?.probes[0]?.route ??
    (search && new URL(search.request.page).pathname)
  const probes = candidates?.plans[0].plan.probes ?? plan?.probes ?? automatic?.probes ?? search?.interactions ?? []
  const routes = [...new Set([...(route ? [route] : []), ...probes.map(p => p.route)])]
  let pagePermission: Awaited<ReturnType<typeof pendingBrowserPage>>
  if (journey.stage === 'ANALYSIS') pagePermission = await pendingBrowserPage(tx, scope, journey)
  else if (journey.stage === 'DISCOVERY')
    for (const page of routes) pagePermission ??= await pendingBrowserPage(tx, scope, journey, page)
  const saved = plan && ['QUESTIONS', 'PAUSED'].includes(current.design.status) ? plan : undefined
  const interactionPermission =
    pagePermission ??
    ((automatic || search || saved) && current.revision
      ? await pendingInteraction(
          tx,
          scope,
          journey,
          current.revision.analysisApprovalContentHash,
          automatic?.probes ?? search?.interactions ?? saved?.probes ?? [],
        )
      : undefined)
  const effect = !interactionPermission ? await pendingEffect(tx, scope, current) : undefined
  const permission = interactionPermission ?? effect?.permission
  const targetChoice =
    candidates &&
    choices &&
    !permission &&
    current.revision &&
    !(await pendingInteraction(
      tx,
      scope,
      journey,
      current.revision.analysisApprovalContentHash,
      choices.flatMap(c => c.plan.probes),
    ))
      ? {
          name: candidates.name,
          route: candidates.route,
          action: candidates.action,
          expected: candidates.expected,
          options: choices.map(({ label, fingerprint }) => ({ label, fingerprint })),
        }
      : undefined
  const source = search?.source
  const lookup =
    source && current.design.runId && current.design.discoveryRevisionId === current.revision?.id
      ? await tx.journeyDesignCheckpoint.findFirst({
          where: {
            ...scope,
            discoveryRevisionId: current.revision.id,
            runId: current.design.runId,
            operation: { in: ['select_public_post', 'select_examples'] },
          },
          orderBy: { createdAt: 'desc' },
        })
      : null
  const reading = lookup?.status === 'STARTED' && Date.now() - lookup.createdAt.getTime() < 60000
  const prior = lookup && JSON.parse(lookup.detailJson)
  const priorAttempts = prior?.attempt ?? (lookup ? 1 : 0)
  const savedMessage: string | undefined = source?.needsMessage ? prior?.emptyMessage : undefined
  const needsMessage = !!source?.needsMessage && !savedMessage
  const exhausted = priorAttempts >= 3
  const attemptedMessage = !!prior?.messageProbe
  const autoExamples = !!source && !(needsMessage && attemptedMessage) && !reading && !exhausted
  const searchRequest =
    search && !autoExamples && !reading
      ? {
          ...search.request,
          ...(source && { discovery: { exhausted, needsMessage } }),
        }
      : undefined
  return {
    automatic,
    targetChoice,
    choices: targetChoice ? choices : undefined,
    effect,
    permission,
    search,
    autoExamples,
    reading,
    searchRequest,
    priorAttempts,
    savedMessage,
    savedSubmittedMessage: prior?.submittedMessage as string | undefined,
  }
}

export async function automaticDesignVersion(input: Scope, tx: Db) {
  const scope = { journeyId: input.journeyId, targetProjectId: input.targetProjectId }
  const current = await load(scope, tx)
  if (current?.design.status === 'UNKNOWN') {
    const interrupted = await interruptedNavigation(tx, scope, current)
    if (interrupted && interrupted.attempts < 3 && !(await designAccess(tx, scope, current, undefined)).permission)
      return current.design.version
    return
  }
  if (current && (await refreshOutcomeChecks(tx, scope, current))) return current.design.version
  if (current && ((await staleTargets(tx, scope, current)).length || (await recoverBeforeInput(tx, scope, current))))
    return current.design.version
  if (!current || current.plan || current.design.pendingOperation || current.design.status !== 'WAITING') return
  const access = await designAccess(tx, scope, current, await currentBrowserPreview(tx, scope))
  if ((access.automatic || access.autoExamples) && !access.permission) return current.design.version
}

// A previous build paused even when the page failed before the first input.
// Wake that run once. Never automatically repeat a fill, submission or click.
async function recoverBeforeInput(tx: Db, scope: Scope, current: Current) {
  const { design, plan, revision, journey } = current
  if (
    !plan?.allowSearch ||
    !plan.loadResources ||
    plan.recheck ||
    !revision ||
    journey.stage !== 'DISCOVERY' ||
    design.status !== 'QUESTIONS' ||
    design.pendingOperation ||
    !design.runId ||
    Object.keys(plan.pins).length ||
    !plan.probes.every(p => ['search', 'empty'].includes(p.kind))
  )
    return false
  const where = { ...scope, discoveryRevisionId: revision.id }
  const open = await tx.journeyDesignQuestion.findMany({ where: { ...where, open: true } })
  const legacyForm = open.every(q => !q.choice && q.reason === 'UNAPPROVED_SUBMISSION')
  if (
    open.length !== plan.probes.length ||
    (!legacyForm && !open.every(q => !q.choice && retryableInspectionReasons.has(q.reason)))
  )
    return false
  const actions = await tx.journeyDesignCheckpoint.findMany({
    where: {
      ...where,
      runId: design.runId,
      operation: { in: ['navigate', 'fill', 'submit', 'open', 'retry_inspection'] },
    },
    select: { operation: true, status: true },
  })
  if (legacyForm)
    return (
      actions.some(a => a.operation === 'navigate' && a.status === 'DONE') &&
      actions.every(a => a.operation === 'navigate')
    )
  return (
    actions.length === 2 &&
    actions.every(a => a.operation === 'navigate') &&
    actions.some(a => a.status === 'RESERVED') &&
    actions.some(a => a.status === 'DONE')
  )
}

// A stale target is rejected by the isolated reader before input/click.
// Recover older checkpoints once without replaying unrelated findings.
async function staleTargets(tx: Db, scope: Scope, current: Current) {
  const { design, revision, journey, plan } = current
  if (
    !revision ||
    !plan ||
    plan.recheck ||
    design.pendingOperation ||
    !design.runId ||
    design.status !== 'QUESTIONS' ||
    journey.stage !== 'DISCOVERY'
  )
    return []
  const where = { ...scope, discoveryRevisionId: revision.id }
  const stale = await tx.journeyDesignQuestion.findMany({
    where: { ...where, open: true, choice: null, reason: { in: ['STALE_FIELD', 'STALE_TARGET'] } },
  })
  if (!stale.length) return []
  const recorded = await tx.journeyDesignCheckpoint.findMany({
    where: { ...where, runId: design.runId, operation: 'verify_product_knowledge' },
  })
  return stale
    .filter(
      q =>
        !plan.pins[q.probeId] &&
        plan.probes.some(p => p.id === q.probeId) &&
        recorded.some(c => {
          const data = JSON.parse(c.detailJson)
          return data.verificationId === q.verificationId && data.probeId === q.probeId && data.attempts === undefined
        }),
    )
    .map(q => q.probeId)
}

// Earlier builds left even a failed initial GET with a pending operation.
// Resume only a stopped run with one reserved navigation and no interaction.
// A persisted attempt count bounds recovery across refreshes and reconnects.
async function interruptedNavigation(tx: Db, scope: Scope, current: Current) {
  const { design, revision, plan } = current
  if (design.status !== 'UNKNOWN' || !design.pendingOperation || !design.runId || !revision || !plan) return
  const run = { ...scope, discoveryRevisionId: revision.id, runId: design.runId }
  const rows = await tx.journeyDesignCheckpoint.findMany({
    where: run,
    select: { operation: true, status: true, detailJson: true },
  })
  if (!rows.some(row => row.operation === 'inspection' && row.status === 'UNKNOWN')) return
  const effects = rows.filter(row => row.status === 'RESERVED' || row.status === 'DONE')
  if (effects.length !== 1 || effects[0].operation !== 'navigate' || effects[0].status !== 'RESERVED') return
  const event = JSON.parse(effects[0].detailJson)
  if (event.action !== 'navigate' || event.step !== 1 || hash({ run, event }) !== design.pendingOperation) return
  const pins = plan.recheck?.pins ?? plan.pins
  if (pins[event.probeId]) return
  const probe = plan.probes.find(p => p.id === event.probeId)
  if (!probe) return
  const restart = rows.find(row => row.operation === 'retry_inspection' && row.status === 'AUTOMATIC_PAGE')
  const attempts = restart ? JSON.parse(restart.detailJson).attempts : 1
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 3) return
  return { probe, attempts }
}

function mayRetry(plan: DesignPlan | null, questions: { open: boolean; probeId: string; reason: string }[]) {
  const open = questions.filter(q => q.open)
  const pins = plan?.recheck?.pins ?? plan?.pins
  return (
    !!plan &&
    open.length > 0 &&
    open.every(q => q.reason !== 'BINDING_CHANGED' && !pins?.[q.probeId] && plan.probes.some(p => p.id === q.probeId))
  )
}

// Older designers stopped on observed differences. A runtime upgrade can
// refresh unclaimed read-only assignments once, never an interaction grant.
async function refreshOutcomeChecks(tx: Db, scope: Scope, current: Current) {
  const { design, plan, revision, journey } = current
  if (
    design.status !== 'QUESTIONS' ||
    !revision ||
    journey.stage !== 'DISCOVERY' ||
    !plan?.allowSearch ||
    plan.approval !== revision.analysisApprovalContentHash ||
    !design.environmentId ||
    design.pendingOperation ||
    plan.probes.some(p => !['inspect', 'search', 'empty'].includes(p.kind))
  )
    return false
  const where = { ...scope, discoveryRevisionId: revision.id }
  const questions = await tx.journeyDesignQuestion.findMany({ where: { ...where, open: true } })
  if (!questions.length || questions.some(q => q.choice)) return false
  const rows = await tx.journeyVerification.findMany({
    where: { ...where, id: { in: questions.map(q => q.verificationId) } },
  })
  if (
    !questions.every(q => {
      const probe = plan.probes.find(p => p.id === q.probeId)
      const row = rows.find(v => v.id === q.verificationId)
      if (
        !probe ||
        !row ||
        row.probeId !== probe.id ||
        row.probeHash !== hash(probe) ||
        row.scopeHash !== design.scopeHash
      )
        return false
      const check: ObserverCheck = JSON.parse(row.resultJson)
      if (canTestOutcome(probe, check)) return true
      // An old keyboard search may have been blocked after the app trimmed
      // its final space. Recheck only this anonymous search after a runtime change.
      return (
        probe.id === 'search_long_term' &&
        probe.kind === 'empty' &&
        probe.query?.length === 80 &&
        probe.query.endsWith(' ') &&
        !plan.pins[probe.id] &&
        q.reason === 'UNAPPROVED_REQUEST' &&
        row.reason === q.reason &&
        row.status === 'UNRESOLVED' &&
        check.reason === q.reason &&
        check.status === row.status &&
        check.probeId === probe.id &&
        check.bindings.mode === 'keyboard'
      )
    })
  )
    return false
  if ((await designAccess(tx, scope, current, undefined)).permission) return false
  return (await discoveryRecovery(tx, scope, current, true)) === 'REFRESH'
}

// A runtime upgrade can obsolete assignments while the page check is still
// valid. Never refresh an attempted assignment or widen a saved browser grant.
async function discoveryRecovery(
  tx: Db,
  scope: Scope,
  current: Current,
  resumeFindings = false,
): Promise<DesignerView['discoveryRecovery']> {
  const { journey, revision, design, plan } = current
  if (
    journey.stage !== 'DISCOVERY' ||
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    journey.status !== 'ACTIVE' ||
    !revision ||
    revision.status !== 'COLLECTING' ||
    design.status !== (resumeFindings ? 'QUESTIONS' : 'READY') ||
    !plan
  )
    return
  try {
    const state = await discoveryRegistryState(revision, tx)
    if (state === 'CURRENT') return
    // Only settled, read-only searches may be re-inspected. A previous
    // interaction grant or a private browser session cannot be reused.
    const publicSearch =
      plan.allowSearch &&
      plan.probes.every(
        p => (p.kind === 'search' || p.kind === 'empty') && p.fieldName && p.dataRule?.source === 'public',
      )
    if (
      state !== 'RUNTIME_CHANGED' ||
      design.pendingOperation ||
      !design.environmentId ||
      !design.runId ||
      (plan.allowSearch && !resumeFindings && !publicSearch) ||
      plan.recheck ||
      plan.originalPins ||
      !plan.loadResources ||
      revision.targetObservationHash ||
      revision.resourceResolutionHash ||
      revision.targetObservationJson ||
      revision.resourceResolutionJson ||
      revision.cycleId !== journey.activeCycleId ||
      JSON.parse(journey.blockerIdsJson).length ||
      JSON.parse(journey.unresolvedQuestionIdsJson).length
    )
      return 'BLOCKED'
    const ids = [revision.scoutWorkItemId, revision.resourceWorkItemId]
    if (hash([...JSON.parse(journey.activeWorkItemIdsJson)].sort()) !== hash([...ids].sort())) return 'BLOCKED'
    const ready = await tx.qualityJourneyWorkItem.count({
      where: {
        ...scope,
        cycleId: revision.cycleId,
        status: 'ELIGIBLE',
        currentAttempt: 0,
        attempts: { none: {} },
        OR: [
          { id: ids[0], role: 'SCOUT', inputHash: revision.scoutInputHash },
          { id: ids[1], role: 'RESOURCE_EXPLORER', inputHash: revision.resourceInputHash },
        ],
      },
    })
    if (ready !== 2) return 'BLOCKED'
    const preview = await currentBrowserPreview(tx, scope)
    if (
      !preview?.recheck ||
      (publicSearch &&
        (preview.sensitiveStart ||
          preview.pages.some(page => page.access) ||
          (await designAccess(tx, scope, current, preview)).permission)) ||
      preview.environmentId !== design.environmentId ||
      plan.probes.some(
        p =>
          (!resumeFindings && !publicSearch && p.kind !== 'inspect') ||
          p.detailRoute ||
          !preview.pages.some(page => page.observed && page.path === p.route),
      )
    )
      return 'BLOCKED'
    await assertNoManagedWorkerReservation(scope, tx)
    await assertManagedJourneyProviderQuiescent(scope, tx)
    if (resumeFindings) {
      if ((await designContext(journey, revision, design.environmentId, tx)).scopeHash !== design.scopeHash)
        return 'BLOCKED'
    } else if (!(await readVerifiedDesign({ ...scope, discoveryRevisionId: revision.id }, tx))) return 'BLOCKED'
    return 'REFRESH'
  } catch (error) {
    if (error instanceof ServiceError && error.code === 'CONFLICT') return 'BLOCKED'
    throw error
  }
}

export async function readJourneyDesigner(scope: Scope, client: PrismaClient = prisma): Promise<DesignerView | null> {
  const tx = client
  const current = await load(scope, tx)
  if (!current) return null
  const { design, journey, revision, plan, frozen, requirements } = current
  const where = {
    journeyId: scope.journeyId,
    targetProjectId: scope.targetProjectId,
    discoveryRevisionId: revision?.id ?? '',
  }
  const observations = await tx.journeyObservation.findMany({ where, orderBy: { capturedAt: 'asc' } })
  const checks = await tx.journeyVerification.findMany({
    where,
    orderBy: { checkedAt: 'asc' },
    include: { claim: true },
  })
  const questions = await tx.journeyDesignQuestion.findMany({ where })
  const checkpoints = await tx.journeyDesignCheckpoint.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 })
  const access = frozen?.environmentBindings.filter(b => b.discoveryAuthTransitPolicyJson === null) ?? []
  const preview = !plan ? await currentBrowserPreview(tx, scope) : undefined
  const { automatic, targetChoice, permission, autoExamples, reading, searchRequest } = await designAccess(
    tx,
    scope,
    current,
    preview,
  )
  const status = !revision
    ? 'WAITING'
    : design.status === 'UNKNOWN'
      ? 'UNKNOWN'
      : !plan
        ? 'AUTHORIZE'
        : design.status === 'RUNNING' && Date.now() - design.updatedAt.getTime() > 120000
          ? design.pendingOperation
            ? 'UNKNOWN'
            : 'PAUSED'
          : design.status
  const interrupted = await interruptedNavigation(tx, scope, current)
  const recovering = await staleTargets(tx, scope, current)
  const criteria = current.charter ? coverageCriteria(current.charter) : []
  const records = questions.map(
    ({ id, probeId, verificationId, reason, current: description, prior, choice, note, open }) => {
      const check = checks.find(row => row.id === verificationId)
      const observationIds: string[] = JSON.parse(check?.observationIdsJson ?? '[]')
      const complete =
        observationIds.length > 0 &&
        observationIds.every(id => observations.some(o => o.id === id && JSON.parse(o.snapshotJson).complete))
      const probe = plan?.probes.find(p => p.id === probeId)
      const criterion = criteria.find(c => probe?.criterionIndices?.includes(c.criterionIndex))
      const receipt = checkpoints.find(
        c => c.operation === 'verify_product_knowledge' && JSON.parse(c.detailJson).verificationId === verificationId,
      )
      return {
        id,
        probeId,
        reason,
        current: description,
        prior,
        choice: choice as DesignerView['questions'][number]['choice'],
        note,
        open,
        observationIds,
        kind: designOutcome(reason, check?.status, complete),
        attempts: receipt ? JSON.parse(receipt.detailJson).attempts : undefined,
        behavior: criterion?.behavior,
        outcome: criterion?.outcome,
      }
    },
  )
  const issues = records.filter(q => q.open)
  // Keep findings visible without making them unanswered questions.
  for (const probe of plan?.probes ?? []) {
    const pinned = plan?.recheck?.pins[probe.id] ?? plan?.pins[probe.id]
    const check = checks.find(row => row.id === pinned)
    if (check?.status !== 'ACTION_OBSERVED' || issues.some(item => item.probeId === probe.id)) continue
    const result: ObserverCheck = JSON.parse(check.resultJson)
    if (result.status === 'VERIFIED') continue
    const criterion = criteria.find(c => probe.criterionIndices?.includes(c.criterionIndex))
    issues.push({
      id: check.id,
      probeId: probe.id,
      reason: check.reason,
      current: result.subject + ' · ' + result.signal,
      prior: '',
      choice: null,
      note: '',
      open: false,
      observationIds: result.observationIds,
      kind: designOutcome(check.reason, result.status, true),
      attempts: undefined,
      behavior: criterion?.behavior,
      outcome: criterion?.outcome,
    })
  }
  const planned = Boolean(plan || automatic || targetChoice || autoExamples || reading || searchRequest || permission)
  return {
    version: design.version,
    criteriaCheck:
      journey.stage === 'DISCOVERY'
        ? !planned && preview?.recheck && current.charter
          ? checkCriteria(preview, current.charter)
          : undefined
        : await readCriteriaCheck(tx, scope),
    canReviseCriteria: criteriaChangeable(current) && !(automatic || autoExamples || reading),
    preview:
      preview &&
      (!revision ||
        access.some(env => env.environmentId === preview.environmentId && env.targetOrigin === preview.origin))
        ? preview.pages
        : undefined,
    targetChoice,
    automatic: Boolean(
      (interrupted && interrupted.attempts < 3 && !permission) ||
      (await refreshOutcomeChecks(tx, scope, current)) ||
      recovering.length ||
      automatic ||
      autoExamples ||
      reading ||
      (await recoverBeforeInput(tx, scope, current)),
    ),
    searchRequest,
    discoveryRecovery: await discoveryRecovery(tx, scope, current),
    permission,
    interruptedPage: interrupted?.probe.route,
    retryInspection: !!interrupted || (status === 'QUESTIONS' && !design.pendingOperation && mayRetry(plan, questions)),
    status: (interrupted || status === 'QUESTIONS' ? 'ATTENTION' : status) as DesignerView['status'],
    routes: frozen?.routes ?? [],
    requirements,
    environments: access.map(b => ({ id: b.environmentId, origin: b.targetOrigin })),
    probes: plan?.probes ?? [],
    observations: observations.map(row => {
      const state: ObserverObservation = JSON.parse(row.snapshotJson)
      return {
        id: row.id,
        route: row.route,
        capturedAt: state.capturedAt,
        complete: state.complete,
        tree: state.tree.map(({ name, role, region, enabled }) => ({ name, role, region, enabled })),
      }
    }),
    checks: checks.map(row => {
      const result: ObserverCheck = JSON.parse(row.resultJson)
      return {
        id: row.id,
        probeId: row.probeId,
        claimRevisionId: row.claimRevisionId ?? '',
        subject: result.subject,
        signal: result.signal,
        status: row.status,
        observationIds: JSON.parse(row.observationIdsJson),
        reused: row.status === 'VERIFIED' && row.claim?.journeyId !== scope.journeyId,
      }
    }),
    issues,
    questions: records.filter(q => !q.open),
    checkpoints: checkpoints
      .reverse()
      .map(row => ({ operation: row.operation, status: row.status, time: row.createdAt.toISOString() })),
  }
}

async function answer(tx: Db, run: RunScope, plan: DesignPlan, command: Extract<DesignerCommand, { type: 'answer' }>) {
  const { journeyId, targetProjectId, discoveryRevisionId } = run
  const where = { journeyId, targetProjectId, discoveryRevisionId }
  const question = await tx.journeyDesignQuestion.findFirst({ where: { ...where, id: command.questionId, open: true } })
  if (!question || question.reason !== 'BINDING_CHANGED' || !plan.recheck || command.choice !== 'Expected change')
    blocked('Reload to review the changed control.')
  const probe = plan.probes.find(p => p.id === question.probeId)
  if (!probe) blocked()
  const { choice, note } = command
  plan.recheck.answers ??= {}
  plan.recheck.answers[probe.id] = question.verificationId
  await tx.journeyDesignQuestion.update({ where: { id: question.id }, data: { open: false, choice, note } })
  await checkpoint(tx, run, 'answer', 'RECHECK', {
    ...command,
    verificationId: question.verificationId,
  })
  logManagedJourney('design.answer', { journeyId })
  return (await tx.journeyDesignQuestion.count({ where: { ...where, open: true } })) ? 'QUESTIONS' : 'PAUSED'
}

type ExampleRead = {
  run: RunScope
  route: string
  environmentId: string
  origin: string
  body: boolean
  articlesOnly: boolean
  needsAbsent: boolean
  attempt: number
  scopeHash: string
  approval: string
  emptyMessage?: string
  submittedMessage?: string
}
/** The person can change approved criteria while design has no result and no worker or browser action is active. */
function criteriaChangeable({ design, journey, revision }: Current) {
  return (
    journey.stage === 'DISCOVERY' &&
    journey.status === 'ACTIVE' &&
    journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
    revision?.status === 'COLLECTING' &&
    revision.scoutWorkItem.status === 'ELIGIBLE' &&
    revision.scoutWorkItem.currentAttempt === 0 &&
    ['WAITING', 'QUESTIONS', 'PAUSED'].includes(design.status) &&
    !design.pendingOperation
  )
}

/** Clears a design without a result. The caller returns the criteria to review in the same transaction. */
export async function clearDesignForCriteriaChange(scope: Scope, version: number, tx: Db) {
  const current = await load(scope, tx)
  if (!current || !criteriaChangeable(current)) blocked('Reload this Journey before changing the criteria.')
  await assertNoManagedWorkerReservation(scope, tx)
  await assertManagedJourneyProviderQuiescent(scope, tx)
  const reset = await tx.journeyDesign.updateMany({
    where: { ...scope, version, pendingOperation: null },
    data: {
      status: 'WAITING',
      planJson: null,
      runId: null,
      discoveryRevisionId: null,
      scopeHash: null,
      environmentId: null,
      version: { increment: 1 },
    },
  })
  if (reset.count !== 1) blocked('Reload this Journey before changing the criteria.')
}

async function reserve(
  input: Request,
  tx: Db,
  resolved?: { read: ExampleRead; examples: Awaited<ReturnType<typeof readPublicExamples>>; messageProbe?: boolean },
  restoringVerifiedPlan = false,
): Promise<
  | Parameters<typeof runDesignInspection>[0]
  | { read: ExampleRead }
  | { probe: ObserverProbe; submittedProbe?: ObserverProbe }
  | null
> {
  const { journeyId, targetProjectId, version, expectedStateHash } = input
  let command = designerCommandSchema.parse(input.command)
  const directAuthorization = command.type === 'authorize'
  if (
    command.type === 'authorize' &&
    !restoringVerifiedPlan &&
    command.probes.some(probe => probe.dataRule || probe.live || probe.initialQuery)
  )
    blocked('Runtime data selection requires a server-discovered public example.')
  let recoveryIds: string[] | undefined
  const scope = { journeyId, targetProjectId }
  const current = await load(scope, tx)
  if (!current) blocked()
  const { design, journey, revision, requirements, frozen } = current
  const access = await designAccess(
    tx,
    scope,
    current,
    current.plan ? undefined : await currentBrowserPreview(tx, scope),
  )
  let effectGrant: { probeId: string; digest: string } | undefined
  if (command.type === 'allowEffect') {
    if (!access.effect || access.effect.permission.fingerprint !== command.fingerprint) blocked()
    effectGrant = access.effect.grant
    recoveryIds = [effectGrant.probeId]
    command = { type: 'retryInspection' }
  }
  if (command.type === 'allowPage') {
    if (access.effect) blocked()
    if (
      !access.permission ||
      access.permission.fingerprint !== command.fingerprint ||
      journey.status !== 'ACTIVE' ||
      journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
      journey.stateHash !== expectedStateHash ||
      design.version !== version ||
      design.pendingOperation ||
      ['UNKNOWN', 'RUNNING'].includes(design.status) ||
      JSON.parse(journey.blockerIdsJson).length
    )
      blocked()
    const changed = await tx.journeyDesign.updateMany({
      where: { ...scope, version, pendingOperation: null },
      data: { version: { increment: 1 } },
    })
    if (changed.count !== 1) blocked()
    await saveBrowserRecord(
      tx,
      scope,
      journey.activeCycleId,
      'BROWSER_PAGE_PERMISSION',
      command.fingerprint,
      ':' + command.fingerprint,
    )
    return null
  }
  if (access.permission && !effectGrant) blocked('Confirm page access and sharing first.')
  if (command.type === 'chooseTarget') {
    const { fingerprint } = command
    const selected = access.choices?.find(c => c.fingerprint === fingerprint)
    if (!selected || design.status !== 'WAITING') blocked('The available controls changed. Reload this Journey.')
    command = selected.plan
  }
  if (command.type === 'searchExamples') {
    const authorized = access.search?.authorize(command)
    if (!authorized || design.status !== 'WAITING' || access.search?.source)
      blocked('Use distinct public search terms and expected results from the approved scope.')
    command = authorized
  }
  const resumeFindings =
    (command.type === 'automatic' || command.type === 'retryInspection') &&
    (await refreshOutcomeChecks(tx, scope, current))
  if (resumeFindings) command = { type: 'refreshDiscovery' }
  const interrupted =
    command.type === 'retryInspection' || command.type === 'automatic'
      ? await interruptedNavigation(tx, scope, current)
      : undefined
  const automaticRestart = !!interrupted && command.type === 'automatic'
  if (automaticRestart) {
    if (interrupted.attempts >= 3) blocked('Automatic page retries are exhausted.')
    command = { type: 'retryInspection' }
  }
  if (command.type === 'automatic') {
    const stale = await staleTargets(tx, scope, current)
    if (stale.length) recoveryIds = stale
  }
  if (command.type === 'automatic' && (recoveryIds || (await recoverBeforeInput(tx, scope, current))))
    command = { type: 'retryInspection' }
  if (command.type === 'automatic' && access.automatic) {
    if (design.status !== 'WAITING') blocked()
    command = access.automatic
  }
  const owner = journey.currentCoordinatorSession
  const stale = design.status === 'RUNNING' && Date.now() - design.updatedAt.getTime() > 120000
  if (
    !revision ||
    !frozen ||
    !['DISCOVERY', 'AUTOMATION'].includes(journey.stage) ||
    journey.status !== 'ACTIVE' ||
    revision.cycleId !== journey.activeCycleId ||
    !owner ||
    owner.generation === null ||
    owner.ownerPrincipalId !== 'appraise-local:' + targetProjectId ||
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    journey.stateHash !== expectedStateHash ||
    design.version !== version ||
    (!interrupted && (design.pendingOperation || design.status === 'UNKNOWN')) ||
    (design.status === 'RUNNING' && !stale) ||
    JSON.parse(journey.blockerIdsJson).length ||
    JSON.parse(journey.unresolvedQuestionIdsJson).length ||
    (journey.stage === 'AUTOMATION'
      ? revision.status !== 'COMPLETED' ||
        !current.plan?.recheck ||
        !['answer', 'resume', 'retryInspection'].includes(command.type)
      : revision.status !== 'COLLECTING' ||
        revision.scoutWorkItem.status !== 'ELIGIBLE' ||
        revision.scoutWorkItem.currentAttempt !== 0 ||
        !JSON.parse(journey.activeWorkItemIdsJson).includes(revision.scoutWorkItemId))
  )
    blocked('Reload to check the current assignment and pending operations.')
  await assertCurrentCoordinatorSession(
    {
      ...scope,
      coordinatorSessionId: owner.id,
      coordinatorPrincipalId: owner.ownerPrincipalId,
      coordinatorGeneration: owner.generation,
    },
    tx,
  )
  if (command.type === 'automatic' || command.type === 'discoverExamples') {
    const search = access.search
    const source = search?.source
    if (!source || !search || design.status !== 'WAITING') blocked()
    const { environmentId, origin, route, body } = source
    const { scopeHash } = await designContext(journey, revision, environmentId, tx)
    if (resolved) {
      const { read, examples: sample } = resolved
      const examples = sample?.examples
      if (
        !access.reading ||
        read.run.runId !== design.runId ||
        read.run.discoveryRevisionId !== revision.id ||
        read.scopeHash !== scopeHash ||
        read.route !== route ||
        read.origin !== origin ||
        read.approval !== revision.analysisApprovalContentHash
      )
        blocked()
      if (examples && source.needsMessage && !read.emptyMessage && !resolved.messageProbe) {
        const probe = search.emptyProbe(examples, sample?.absent)
        if (probe) {
          await checkpoint(tx, read.run, 'select_examples', 'STARTED', { attempt: read.attempt, messageProbe: true })
          return { probe, submittedProbe: search.emptyProbe(examples, sample?.absent, true) }
        }
      }
      const authorized =
        examples && search.fromContentExamples(examples, read.emptyMessage, read.submittedMessage, sample?.absent)
      await checkpoint(tx, read.run, 'select_examples', authorized ? 'DONE' : 'UNAVAILABLE', {
        attempt: read.attempt,
        ...(resolved.messageProbe && { messageProbe: true }),
        ...(read.emptyMessage && { emptyMessage: read.emptyMessage }),
        ...(read.submittedMessage && { submittedMessage: read.submittedMessage }),
      })
      if (!authorized) {
        const updated = await tx.journeyDesign.updateMany({
          where: { ...scope, version, runId: read.run.runId },
          data: { version: { increment: 1 } },
        })
        if (!updated.count) blocked()
        return null
      }
      command = authorized
    } else {
      const emptyMessage =
        access.savedMessage ?? (command.type === 'discoverExamples' ? command.emptyMessage : undefined)
      if (
        command.type === 'automatic'
          ? !access.autoExamples
          : !access.searchRequest?.discovery || source.needsMessage !== !!emptyMessage
      )
        blocked()
      const run = { ...scope, discoveryRevisionId: revision.id, runId: randomUUID() }
      const saved = await tx.journeyDesign.updateMany({
        where: { ...scope, version, status: 'WAITING', pendingOperation: null },
        data: { version: { increment: 1 }, runId: run.runId, discoveryRevisionId: revision.id, planJson: null },
      })
      if (!saved.count) blocked()
      const attempt = access.priorAttempts >= 3 ? 1 : access.priorAttempts + 1
      await checkpoint(tx, run, 'select_examples', 'STARTED', { attempt, ...(emptyMessage && { emptyMessage }) })
      return {
        read: {
          run,
          environmentId,
          origin,
          route,
          body,
          articlesOnly: source.articlesOnly,
          needsAbsent: source.needsAbsent,
          attempt,
          scopeHash,
          approval: revision.analysisApprovalContentHash,
          emptyMessage,
          submittedMessage: access.savedSubmittedMessage,
        },
      }
    }
  }
  if (command.type === 'refreshDiscovery') {
    if (
      !current.plan ||
      !design.environmentId ||
      !design.runId ||
      (await discoveryRecovery(tx, scope, current, resumeFindings)) !== 'REFRESH'
    )
      blocked('The design assignments changed. Reload before continuing.')
    const binding = {
      ...scope,
      coordinatorSessionId: owner.id,
      coordinatorGeneration: owner.generation,
      coordinatorPrincipalId: owner.ownerPrincipalId,
    }
    const predecessor = { ...scope, expectedActiveDiscoveryRevisionId: revision.id }
    // Invalidation, replacement and the new browser reservation commit together.
    // A failed guard rolls all of them back. No old observation becomes fresh evidence.
    const validated = await revalidateQualityJourneyDiscovery(predecessor, tx, binding)
    if (validated.valid) blocked()
    const { discoveryRevision: fresh } = await retryQualityJourneyDiscovery(
      {
        ...predecessor,
        idempotencyKey: 'design-refresh:' + revision.id,
        reason: 'Refresh unstarted design assignments after a local runtime update.',
      },
      tx,
      binding,
    )
    if (
      fresh.scoutScopeJson !== revision.scoutScopeJson ||
      fresh.analysisDecisionId !== revision.analysisDecisionId ||
      fresh.analysisApprovalContentHash !== revision.analysisApprovalContentHash
    )
      blocked()
    await checkpoint(
      tx,
      { ...scope, discoveryRevisionId: revision.id, runId: design.runId },
      'refresh_discovery',
      'SUPERSEDED',
      { successor: fresh.id, pins: current.plan.pins },
    )
    const next = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId }, select: { stateHash: true } })
    return reserve(
      {
        ...scope,
        expectedStateHash: next.stateHash,
        version,
        command: {
          type: 'authorize',
          environmentId: design.environmentId,
          allowSearch: current.plan.allowSearch,
          loadResources: true,
          ...(!current.plan.allowSearch && { useStartGrant: true as const }),
          probes: current.plan.probes,
        },
      },
      tx,
      undefined,
      true,
    )
  }
  const run = { ...scope, discoveryRevisionId: revision.id, runId: randomUUID() }
  let plan = current.plan
  let environmentId = design.environmentId
  let status = 'RUNNING'
  if (command.type === 'authorize') {
    if (plan) blocked()
    environmentId = command.environmentId
    if (
      command.probes.some(p => p.kind === 'activate' || p.kind === 'type') &&
      directAuthorization &&
      (!access.automatic || hash(command) !== hash(access.automatic))
    )
      blocked('Reload to use the approved interaction and observed control.')
    if (command.useStartGrant) {
      const preview = await currentBrowserPreview(tx, scope)
      if (
        !preview?.recheck ||
        preview.environmentId !== environmentId ||
        command.allowSearch ||
        !command.loadResources ||
        command.probes.some(
          probe =>
            !['inspect', 'activate', 'type'].includes(probe.kind) ||
            probe.detailRoute ||
            !preview.pages.some(page => page.observed && page.path === probe.route),
        )
      )
        blocked('Review permission for this page and environment before starting design.')
    }
    plan = {
      probes: command.probes,
      allowSearch: command.allowSearch,
      ...(command.loadResources && { loadResources: true as const }),
      pins: {},
      approval: revision.analysisApprovalContentHash,
    }
    await checkpoint(tx, run, 'authorize', 'APPROVED', { planHash: hash(plan), environmentId })
  } else {
    if (!plan || !environmentId || plan.approval !== revision.analysisApprovalContentHash) blocked()
    if (interrupted) {
      const open = await tx.journeyDesignQuestion.findMany({
        where: { ...scope, discoveryRevisionId: revision.id, open: true },
        select: { probeId: true },
      })
      recoveryIds = plan.probes.filter(p => !open.some(issue => issue.probeId === p.id)).map(p => p.id)
      if (!recoveryIds.includes(interrupted.probe.id)) blocked()
      await checkpoint(tx, run, 'retry_inspection', automaticRestart ? 'AUTOMATIC_PAGE' : 'RESTART_PAGE', {
        previousRunId: design.runId,
        probeId: interrupted.probe.id,
        attempts: automaticRestart ? interrupted.attempts + 1 : 1,
      })
    } else if (command.type === 'retryInspection') {
      const where = {
        ...scope,
        discoveryRevisionId: revision.id,
        open: true,
        ...(recoveryIds && { probeId: { in: recoveryIds } }),
      }
      const open = await tx.journeyDesignQuestion.findMany({ where })
      if (design.status !== 'QUESTIONS' || !mayRetry(plan, open)) blocked()
      if (effectGrant)
        await checkpoint(tx, run, 'allow_effect', 'ONCE', {
          verification: open[0].verificationId,
          probeId: effectGrant.probeId,
        })
      await tx.journeyDesignQuestion.updateMany({ where, data: { open: false } })
      await checkpoint(tx, run, 'retry_inspection', 'RECHECK', { questions: open.map(q => q.id) })
    } else if (command.type === 'answer') {
      status = await answer(tx, run, plan, command)
    } else if (command.type === 'invalidate') {
      const row = await tx.journeyVerification.findFirst({
        where: {
          ...scope,
          discoveryRevisionId: revision.id,
          claimRevisionId: command.claimRevisionId,
          status: 'VERIFIED',
          id: { in: Object.values(plan.pins) },
        },
      })
      if (!row) blocked()
      await tx.journeyVerification.create({
        data: {
          ...row,
          ...run,
          id: randomUUID(),
          status: 'INVALIDATED',
          reason: 'OPERATOR_INVALIDATED',
          checkedAt: new Date(),
        },
      })
      delete plan.pins[row.probeId]
      await checkpoint(tx, run, 'invalidate', 'STALE', { verificationId: row.id })
      status = 'PAUSED'
    } else if (
      (design.status !== 'PAUSED' && !stale) ||
      (await tx.journeyDesignQuestion.count({ where: { ...scope, discoveryRevisionId: revision.id, open: true } }))
    )
      blocked()
  }
  if (missingDesignCoverage(current.charter, plan.probes))
    blocked(
      'These checks do not exercise the approved requirements. Review the selected controls and expected outcomes.',
    )
  const ids = plan.probes.map(p => p.id)
  const covered = [...new Set(plan.probes.flatMap(p => p.requirementIds))].sort()
  if (
    new Set(ids).size !== ids.length ||
    ids.some(id => id in Object.prototype) ||
    hash(covered) !== hash(requirements.map(r => r.id).sort()) ||
    plan.probes.some(
      p =>
        !frozen.routes.includes(p.route) ||
        (!plan!.allowSearch && !['inspect', 'activate', 'type'].includes(p.kind)) ||
        (p.query?.length ?? 0) > 80,
    )
  )
    blocked('Choose approved pages, public examples up to 80 characters and a check for every requirement.')
  const context = await designContext(journey, revision, environmentId, tx)
  if (current.plan && design.scopeHash !== context.scopeHash) blocked()
  const saved = await tx.journeyDesign.updateMany({
    where: { ...scope, version, pendingOperation: interrupted ? design.pendingOperation : null },
    data: {
      status,
      pendingOperation: null,
      planJson: json(plan),
      version: { increment: 1 },
      environmentId,
      scopeHash: context.scopeHash,
      runId: run.runId,
      discoveryRevisionId: revision.id,
    },
  })
  if (saved.count !== 1) blocked()
  if (status !== 'RUNNING') return null
  return {
    run,
    environmentId,
    plan,
    recoveryIds,
    effectGrant,
    attemptOffset: automaticRestart ? interrupted.attempts : recoveryIds && !interrupted ? 1 : 0,
    expectedStateHash,
    ownerId: owner.id,
    generation: owner.generation,
    ...context,
  }
}

export async function saveJourneyDesigner(input: Request, client: PrismaClient = prisma) {
  let reservation = await client.$transaction(tx => reserve(input, tx))
  if (reservation && 'read' in reservation) {
    // Browser I/O stays outside the transaction. Re-validate the exact approval
    // and reservation before any text can be used in a search.
    const { read } = reservation
    const examples = await readPublicExamples(
      {
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        environmentId: read.environmentId,
        origin: read.origin,
        scopeHash: read.scopeHash,
        routes: [read.route],
        allowSearch: false,
        loadResources: true,
      },
      read.route,
      read.body,
      read.articlesOnly,
      read.needsAbsent,
    )
    const next = { ...input, version: input.version + 1 }
    reservation = await client.$transaction(tx => reserve(next, tx, { read, examples }))
    if (reservation && 'probe' in reservation) {
      const discover = async (probe: ObserverProbe) => {
        const browser = await startJourneyObserver()
        try {
          const [check] = await observeJourney(
            browser.page,
            {
              journeyId: input.journeyId,
              targetProjectId: input.targetProjectId,
              environmentId: read.environmentId,
              origin: read.origin,
              scopeHash: read.scopeHash,
              routes: [read.route],
              allowSearch: true,
              loadResources: true,
            },
            [probe],
            { discoverEmpty: true, before() {}, after() {}, observe() {}, check() {} },
          )
          if (check.reason === 'EMPTY_STATE_DISCOVERED') return check.signal
        } catch {
          // A blocked or uncertain search cannot supply an expectation. Do not replay it.
        } finally {
          await browser.close()
        }
      }
      const emptyMessage = await discover(reservation.probe)
      const submittedMessage =
        emptyMessage && reservation.submittedProbe ? await discover(reservation.submittedProbe) : undefined
      reservation = await client.$transaction(tx =>
        reserve(next, tx, { read: { ...read, emptyMessage, submittedMessage }, examples, messageProbe: true }),
      )
    }
  }
  if (!reservation || 'read' in reservation || 'probe' in reservation) return
  const successor = await runDesignInspection(reservation, client)
  return successor ?? (input.command.type === 'refreshDiscovery' ? reservation.expectedStateHash : undefined)
}
