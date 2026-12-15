import { currentBrowserPreview } from './analysis-browser-grant'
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
  checkpoint,
  designContext,
  frozenSchema,
  planSchema,
  type DesignPlan,
  type RunScope,
} from './journey-design-knowledge'
import { runDesignInspection } from './journey-design-inspection'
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
    design.planJson && revision?.id === design.discoveryRevisionId
      ? planSchema.parse(JSON.parse(design.planJson))
      : null
  return { design, journey, revision, requirements, plan, frozen }
}

export async function readJourneyDesigner(scope: Scope, client: PrismaClient = prisma): Promise<DesignerView | null> {
  const tx = client
  const current = await load(scope, tx)
  if (!current) return null
  const { design, revision, plan, frozen, requirements } = current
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
  const candidates: NonNullable<DesignerView['candidates']> = []
  if (!plan && revision && access.length === 1 && frozen?.routes.length === 1) {
    const { scopeHash } = await designContext(current.journey, revision, access[0].environmentId, tx)
    const prior = await tx.journeyProductClaim.findMany({
      where: {
        targetProjectId: scope.targetProjectId,
        scopeHash,
        checks: { none: { status: { in: ['MISMATCH', 'INVALIDATED'] } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 32,
    })
    const seen = new Set<string>()
    for (const claim of prior) {
      if (seen.has(claim.subjectKey)) continue
      seen.add(claim.subjectKey)
      const source = await tx.journeyObservation.findFirst({
        where: {
          id: JSON.parse(claim.observationIdsJson)[0],
          journeyId: claim.journeyId,
          scopeHash,
          targetProjectId: scope.targetProjectId,
        },
        select: { route: true },
      })
      if (source?.route === frozen.routes[0])
        candidates.push({ action: claim.action, subject: claim.subject, signal: claim.signal })
    }
  }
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
  return {
    version: design.version,
    recheckApproved: preview?.recheck,
    preview:
      preview &&
      (!revision ||
        access.some(env => env.environmentId === preview.environmentId && env.targetOrigin === preview.origin))
        ? preview.pages
        : undefined,
    candidates,
    status: status as DesignerView['status'],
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
    questions: questions.map(({ id, probeId, verificationId, reason, current, prior, choice, note, open }) => ({
      id,
      probeId,
      reason,
      current,
      prior,
      choice: choice as DesignerView['questions'][number]['choice'],
      note,
      open,
      observationIds: JSON.parse(checks.find(row => row.id === verificationId)?.observationIdsJson ?? '[]'),
    })),
    checkpoints: checkpoints
      .reverse()
      .map(row => ({ operation: row.operation, status: row.status, time: row.createdAt.toISOString() })),
  }
}

async function answer(tx: Db, run: RunScope, plan: DesignPlan, command: Extract<DesignerCommand, { type: 'answer' }>) {
  const { journeyId, targetProjectId, discoveryRevisionId } = run
  const where = { journeyId, targetProjectId, discoveryRevisionId }
  const question = await tx.journeyDesignQuestion.findFirst({ where: { ...where, id: command.questionId, open: true } })
  if (!question) blocked('The question has already changed.')
  const probe = plan.probes.find(p => p.id === question.probeId)
  if (!probe) blocked()
  const { choice, note } = command
  const open = choice === 'Unsure' || choice === 'Possible regression'
  if (plan.recheck && !open) {
    plan.recheck.answers ??= {}
    plan.recheck.answers[probe.id] = question.verificationId
  }
  await tx.journeyDesignQuestion.update({ where: { id: question.id }, data: { open, choice, note } })
  await checkpoint(tx, run, choice === 'Possible regression' ? 'finding' : 'answer', open ? 'UNRESOLVED' : 'RECHECK', {
    ...command,
    verificationId: question.verificationId,
  })
  logManagedJourney('design.answer', { journeyId })
  return (await tx.journeyDesignQuestion.count({ where: { ...where, open: true } })) ? 'QUESTIONS' : 'PAUSED'
}

async function reserve(input: Request, tx: Db) {
  const { journeyId, targetProjectId, version, expectedStateHash } = input
  const command = designerCommandSchema.parse(input.command)
  const scope = { journeyId, targetProjectId }
  const current = await load(scope, tx)
  if (!current) blocked()
  const { design, journey, revision, requirements, frozen } = current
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
    design.pendingOperation ||
    design.status === 'UNKNOWN' ||
    (design.status === 'RUNNING' && !stale) ||
    JSON.parse(journey.blockerIdsJson).length ||
    JSON.parse(journey.unresolvedQuestionIdsJson).length ||
    (journey.stage === 'AUTOMATION'
      ? revision.status !== 'COMPLETED' || !current.plan?.recheck || !['answer', 'resume'].includes(command.type)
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
  const run = { ...scope, discoveryRevisionId: revision.id, runId: randomUUID() }
  let plan = current.plan
  let environmentId = design.environmentId
  let status = 'RUNNING'
  if (command.type === 'authorize') {
    if (plan) blocked()
    environmentId = command.environmentId
    if (command.useStartGrant) {
      const preview = await currentBrowserPreview(tx, scope)
      if (
        !preview?.recheck ||
        preview.environmentId !== environmentId ||
        command.allowSearch ||
        !command.loadResources ||
        command.probes.some(
          probe =>
            probe.kind !== 'inspect' ||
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
    if (command.type === 'answer') {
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
  const ids = plan.probes.map(p => p.id)
  const covered = [...new Set(plan.probes.flatMap(p => p.requirementIds))].sort()
  if (
    new Set(ids).size !== ids.length ||
    ids.some(id => id in Object.prototype) ||
    hash(covered) !== hash(requirements.map(r => r.id).sort()) ||
    new Set(plan.probes.map(p => p.route)).size !== 1 ||
    plan.probes.some(
      p =>
        !frozen.routes.includes(p.route) || (!plan!.allowSearch && p.kind !== 'inspect') || (p.query?.length ?? 0) > 80,
    )
  )
    blocked(
      'Choose one approved route, public examples up to 80 characters and a check for every requirement. Search needs explicit permission.',
    )
  const context = await designContext(journey, revision, environmentId, tx)
  if (current.plan && design.scopeHash !== context.scopeHash) blocked()
  const saved = await tx.journeyDesign.updateMany({
    where: { ...scope, version, pendingOperation: null },
    data: {
      status,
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
  return { run, environmentId, plan, expectedStateHash, ownerId: owner.id, generation: owner.generation, ...context }
}

export async function saveJourneyDesigner(input: Request, client: PrismaClient = prisma) {
  const reservation = await client.$transaction(tx => reserve(input, tx))
  if (reservation) return runDesignInspection(reservation, client)
}
