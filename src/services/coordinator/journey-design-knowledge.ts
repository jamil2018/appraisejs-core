import { randomUUID } from 'node:crypto'
import type {
  Prisma,
  QualityJourney,
  QualityJourneyDiscoveryRevision,
  JourneyVerification,
  JourneyDesign,
} from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { designProbeSchema, type DesignProbe } from '@/lib/quality-journey/designer'
import { ServiceError } from '@/services/shared/errors'
import { logManagedJourney } from './app-managed-journey-log'
import type { ObserverCheck, ObserverObservation } from './journey-observer-contract'

type Db = Prisma.TransactionClient
export type DesignScope = { journeyId: string; targetProjectId: string; discoveryRevisionId: string }
export type RunScope = DesignScope & { runId: string }
export const planSchema = z
  .object({
    probes: z.array(designProbeSchema).min(1).max(16),
    allowSearch: z.boolean(),
    loadResources: z.literal(true).optional(),
    pins: z.record(z.string()),
    approval: z.string(),
    originalPins: z.record(z.string()).optional(),
    recheck: z
      .object({ portfolioId: z.string(), pins: z.record(z.string()), answers: z.record(z.string()).optional() })
      .optional(),
  })
  .strict()
export type DesignPlan = z.infer<typeof planSchema>
export const frozenSchema = z.object({
  routes: z.array(z.string()),
  environmentBindings: z.array(
    z.object({
      environmentId: z.string(),
      targetOrigin: z.string(),
      scopeVersion: z.number().int(),
      discoveryAuthTransitPolicyJson: z.string().nullable(),
    }),
  ),
})

export function blocked(
  message = 'Design evidence is missing or stale. Review the affected check before continuing.',
): never {
  throw new ServiceError(message, 'CONFLICT')
}

export async function designContext(
  journey: QualityJourney,
  revision: QualityJourneyDiscoveryRevision,
  environmentId: string,
  tx: Db,
) {
  const binding = frozenSchema
    .parse(JSON.parse(revision.scoutScopeJson))
    .environmentBindings.find(b => b.environmentId === environmentId)
  const env = await tx.environment.findFirst({
    where: { id: environmentId, targetProjectId: journey.targetProjectId, archivedAt: null },
    select: { baseUrl: true, scopeVersion: true, discoveryAuthTransitPolicyJson: true },
  })
  if (
    !env ||
    !binding ||
    env.scopeVersion !== binding.scopeVersion ||
    env.discoveryAuthTransitPolicyJson !== null ||
    binding.discoveryAuthTransitPolicyJson !== null ||
    new URL(env.baseUrl).origin !== binding.targetOrigin ||
    revision.journeyId !== journey.id ||
    revision.targetProjectId !== journey.targetProjectId ||
    revision.id !== journey.activeDiscoveryRevisionId ||
    revision.cycleId !== journey.activeCycleId ||
    !['COLLECTING', 'COMPLETED'].includes(revision.status)
  )
    blocked()
  const context = {
    ...binding,
    targetProjectId: journey.targetProjectId,
    access: 'ANONYMOUS',
    locale: 'en-US',
    flags: 'fresh-profile',
    provider: journey.managedWorkerProvider,
    account: hash(journey.managedChatGptAccountKey),
    captureVersion: 1,
  }
  return { context, scopeHash: hash(context), origin: binding.targetOrigin }
}

export function checkpoint(tx: Db, scope: RunScope, operation: string, status: string, detail: unknown = {}) {
  const { journeyId, targetProjectId, discoveryRevisionId, runId } = scope
  return tx.journeyDesignCheckpoint.create({
    data: {
      id: randomUUID(),
      journeyId,
      targetProjectId,
      discoveryRevisionId,
      runId,
      operation,
      status,
      detailJson: json(detail),
    },
  })
}

// Separate the identity of a reusable check from its mutable locator and observed outcome.
function subjectKey(p: DesignProbe) {
  return hash({
    route: p.route,
    kind: p.kind,
    region: p.region ?? 'main',
    data: hash(p.query ?? null),
    control: p.kind === 'inspect' ? p.expected : null,
  })
}

export async function lookupCandidate(tx: Db, targetProjectId: string, scopeHash: string, probe: DesignProbe) {
  return tx.journeyProductClaim.findFirst({
    where: { targetProjectId, scopeHash, subjectKey: subjectKey(probe) },
    orderBy: { revision: 'desc' },
  })
}

async function readEvidence(tx: Db, scope: RunScope, scopeHash: string, check: ObserverCheck, probe: DesignProbe) {
  const ids = [...new Set(check.observationIds)]
  const rows = await tx.journeyObservation.findMany({ where: { ...scope, scopeHash, id: { in: ids } } })
  if (rows.length !== ids.length) blocked()
  const states = ids.map(id => {
    const row = rows.find(r => r.id === id)!
    const state: ObserverObservation = JSON.parse(row.snapshotJson)
    if (
      state.id !== id ||
      hash(state) !== row.digest ||
      hash(JSON.parse(row.contextJson)) !== scopeHash ||
      state.route !== row.route ||
      ![probe.route, probe.detailRoute].includes(row.route) ||
      state.signature !== row.signature ||
      state.generation !== row.generation ||
      state.capturedAt !== row.capturedAt.toISOString() ||
      row.captureVersion !== 1
    )
      blocked()
    return state
  })
  if (check.status === 'VERIFIED') {
    if (
      !states.length ||
      states.some(s => !s.complete) ||
      !states.some(s => s.id === check.beforeId && s.route === probe.route) ||
      !states.some(s => s.id === check.afterId && s.route === (probe.detailRoute ?? probe.route)) ||
      (probe.kind !== 'inspect' && (states.length < 2 || check.beforeId === check.afterId))
    )
      blocked()
    const events = await tx.journeyDesignCheckpoint.findMany({ where: { ...scope, status: 'DONE' } })
    const actions = events.filter(event => JSON.parse(event.detailJson).probeId === probe.id).map(e => e.operation)
    const required =
      probe.kind === 'inspect'
        ? []
        : probe.kind === 'fill'
          ? ['fill']
          : probe.kind === 'detail'
            ? ['fill', 'submit', 'open']
            : ['fill', 'submit']
    if (
      states.length !== required.length + 1 ||
      !states[0].tree.some(
        n =>
          n.enabled &&
          n.ref === check.targetRef &&
          n.locator === (probe.kind === 'inspect' ? check.bindings.result : check.bindings.field),
      ) ||
      !states
        .at(-1)
        ?.tree.some(
          n =>
            n.enabled &&
            n.ref === check.signalRef &&
            (probe.kind === 'fill'
              ? n.locator === check.bindings.field
              : n.name === probe.expected && n.name === check.signal && n.locator === check.bindings.result),
        ) ||
      states[0].id !== check.beforeId ||
      states.at(-1)?.id !== check.afterId ||
      required.some((action, i) => {
        const transition = states[i + 1].transition
        return (
          !actions.includes(action) ||
          !transition ||
          transition.action !== action ||
          transition.beforeId !== states[i].id ||
          !states[i].tree.some(n => n.enabled && n.ref === transition.targetRef) ||
          (action === 'fill' && !transition.inputAccepted) ||
          (action === 'open' && !transition.documentChanged)
        )
      })
    )
      blocked()
  }
  return {
    states,
    evidenceHash: hash({ scope, scopeHash, probeHash: hash(probe), check, digests: states.map(s => hash(s)) }),
  }
}

// A later human decision alone never clears an earlier contradiction. Only a matching
// follow-up from the same consuming Journey may discharge it for that Journey.
async function disputed(tx: Db, scope: DesignScope, scopeHash: string, claimRevisionId: string) {
  const where = { targetProjectId: scope.targetProjectId, scopeHash, claimRevisionId }
  const conflict = await tx.journeyVerification.findFirst({
    where: { ...where, status: { in: ['MISMATCH', 'INVALIDATED'] } },
    orderBy: { checkedAt: 'desc' },
  })
  if (!conflict) return false
  if (conflict.status === 'INVALIDATED') return true
  return !(await tx.journeyVerification.findFirst({
    where: {
      ...where,
      journeyId: scope.journeyId,
      discoveryRevisionId: scope.discoveryRevisionId,
      status: 'VERIFIED',
      reason: { in: ['RECONCILED_MATCH', 'SUCCESSOR_REVIEW_REQUIRED'] },
      checkedAt: { gt: conflict.checkedAt },
    },
  }))
}

export async function recordVerification(
  tx: Db,
  scope: RunScope,
  scopeHash: string,
  probe: DesignProbe,
  check: ObserverCheck,
  reviewed?: JourneyVerification,
  answeredVerificationId?: string,
) {
  if (check.probeId !== probe.id) blocked()
  const { evidenceHash } = await readEvidence(tx, scope, scopeHash, check, probe)
  const { journeyId, targetProjectId, discoveryRevisionId } = scope
  const prior = await lookupCandidate(tx, targetProjectId, scopeHash, probe)
  const key = { journeyId, discoveryRevisionId, probeId: probe.id }
  const question = await tx.journeyDesignQuestion.findUnique({ where: { journeyId_discoveryRevisionId_probeId: key } })
  const answered = !!question && !question.open && (!reviewed || question.verificationId === answeredVerificationId)
  const changing = !reviewed && answered && question.choice === 'Expected change'
  const matching = prior && prior.subject === check.subject && prior.signal === check.signal
  const dispute = prior && (await disputed(tx, scope, scopeHash, prior.id))
  const reconciled = matching && dispute && answered && (question.choice === 'Different context or data' || !!reviewed)
  const contradiction = prior && (!matching || (dispute && !reconciled))
  const drift =
    reviewed &&
    (reviewed.claimRevisionId !== prior?.id || json(JSON.parse(reviewed.resultJson).bindings) !== json(check.bindings))
  const original = reviewed && (JSON.parse(reviewed.resultJson) as ObserverCheck)
  const successor =
    drift &&
    answered &&
    question.choice === 'Expected change' &&
    question.reason === 'BINDING_CHANGED' &&
    original?.subject === check.subject &&
    original.signal === check.signal &&
    matching &&
    (!dispute || reconciled)
  const status =
    check.status === 'VERIFIED' && drift && !successor
      ? 'UNRESOLVED'
      : check.status === 'VERIFIED' && contradiction && !changing
        ? 'MISMATCH'
        : check.status
  const reason =
    status === 'VERIFIED' && successor
      ? 'SUCCESSOR_REVIEW_REQUIRED'
      : status === 'VERIFIED' && reconciled
        ? 'RECONCILED_MATCH'
        : drift && status === 'UNRESOLVED' && check.status === 'VERIFIED'
          ? 'BINDING_CHANGED'
          : status !== check.status
            ? 'STORED_CLAIM_DIFFERS'
            : check.reason
  const observationIdsJson = json(check.observationIds)
  let claim = prior
  if (status === 'VERIFIED' && (!prior || changing)) {
    const source = changing
      ? await tx.journeyVerification.findFirst({
          where: {
            id: question.verificationId,
            journeyId,
            targetProjectId,
            scopeHash,
            discoveryRevisionId,
            probeId: probe.id,
          },
        })
      : null
    claim = await tx.journeyProductClaim.create({
      data: {
        id: randomUUID(),
        journeyId,
        targetProjectId,
        scopeHash,
        subjectKey: subjectKey(probe),
        revision: (prior?.revision ?? 0) + 1,
        predecessorId: source?.claimRevisionId ?? prior?.id,
        subject: check.subject,
        action: probe.kind,
        signal: check.signal,
        reason,
        observationIdsJson,
      },
    })
  }
  const verification = await tx.journeyVerification.create({
    data: {
      ...scope,
      id: randomUUID(),
      scopeHash,
      probeId: probe.id,
      probeHash: hash(probe),
      claimRevisionId: claim?.id,
      status,
      reason,
      evidenceHash,
      observationIdsJson,
      resultJson: json(check),
    },
  })
  const trace = { journeyId, attemptId: verification.id, reason: status }
  logManagedJourney('design.verified', trace)
  if (status !== 'VERIFIED') {
    const data = {
      verificationId: verification.id,
      prior: prior ? [prior.subject, prior.signal].join(' · ') : 'No verified claim',
      current: [check.subject, check.signal].filter(Boolean).join(' · '),
      reason,
      open: true,
    }
    await tx.journeyDesignQuestion.upsert({
      where: { journeyId_discoveryRevisionId_probeId: key },
      create: { id: randomUUID(), ...key, targetProjectId, ...data },
      update: data,
    })
    logManagedJourney('design.question', trace)
  }
  await checkpoint(tx, scope, 'verify_product_knowledge', status, {
    verificationId: verification.id,
    probeId: probe.id,
  })
  return verification
}

export async function verifyPin(
  tx: Db,
  scope: DesignScope,
  scopeHash: string,
  probe: DesignProbe,
  row: JourneyVerification | undefined,
) {
  return readPinnedObservation(tx, scope, scopeHash, probe, row, false)
}

function sameScope(a: DesignScope, b: DesignScope) {
  return (
    a.journeyId === b.journeyId &&
    a.discoveryRevisionId === b.discoveryRevisionId &&
    a.targetProjectId === b.targetProjectId
  )
}

function assertPinScope(
  scope: DesignScope,
  scopeHash: string,
  probe: DesignProbe,
  row: JourneyVerification | undefined,
): asserts row is JourneyVerification & { claimRevisionId: string } {
  if (
    !row ||
    row.status !== 'VERIFIED' ||
    row.scopeHash !== scopeHash ||
    row.probeHash !== hash(probe) ||
    row.probeId !== probe.id ||
    !sameScope(row, scope) ||
    !row.claimRevisionId ||
    row.method !== 'OWNED_CHROMIUM_V1'
  )
    blocked()
}

function verifiedResult(row: JourneyVerification, probe: DesignProbe) {
  const check: ObserverCheck = JSON.parse(row.resultJson)
  if (
    check.status !== 'VERIFIED' ||
    row.observationIdsJson !== json(check.observationIds) ||
    check.probeId !== probe.id
  )
    blocked()
  return check
}

async function readPinnedObservation(
  tx: Db,
  scope: DesignScope,
  scopeHash: string,
  probe: DesignProbe,
  row: JourneyVerification | undefined,
  historical: boolean,
) {
  assertPinScope(scope, scopeHash, probe, row)
  const claim = historical
    ? await tx.journeyProductClaim.findFirst({
        where: {
          id: row.claimRevisionId,
          targetProjectId: scope.targetProjectId,
          scopeHash,
          subjectKey: subjectKey(probe),
        },
      })
    : await lookupCandidate(tx, scope.targetProjectId, scopeHash, probe)
  const check = verifiedResult(row, probe)
  if (
    claim?.id !== row.claimRevisionId ||
    claim.signal !== check.signal ||
    claim.subject !== check.subject ||
    (!historical && (await disputed(tx, scope, scopeHash, claim.id)))
  )
    blocked()
  const { states, evidenceHash } = await readEvidence(tx, { ...scope, runId: row.runId }, scopeHash, check, probe)
  if (evidenceHash !== row.evidenceHash) blocked()
  return {
    id: row.id,
    claimRevisionId: claim.id,
    observationId: check.afterId!,
    evidenceHash,
    subject: check.subject,
    signal: check.signal,
    probe,
    tree: states.flatMap(s => s.tree),
    bindings: check.bindings,
  }
}

// Historical pins authenticate the original grant for a fresh recheck. They can never be returned to a provider.
export async function validateRecheckGrant(input: DesignScope, tx: Db) {
  await loadDesignEvidence(input, tx, true)
}
export async function readVerifiedDesign(input: DesignScope, tx: Db) {
  return loadDesignEvidence(input, tx, false)
}
async function loadDesignEvidence(input: DesignScope, tx: Db, historical: boolean) {
  // Pins may come from several settled runs. Only the stored verification supplies its observation run.
  const { journeyId, targetProjectId, discoveryRevisionId } = input
  const scope = { journeyId, targetProjectId, discoveryRevisionId }
  const source = await checkedDesignSource(scope, tx)
  if (!source) return null
  const { plan, scopeHash, origin, environmentId } = source
  const rows = await tx.journeyVerification.findMany({
    where: { ...scope, id: { in: [...Object.values(plan.pins), ...Object.values(plan.originalPins ?? {})] } },
  })
  const pinned = (ids: Record<string, string>, archive: boolean) =>
    Promise.all(
      plan.probes.map(probe =>
        readPinnedObservation(
          tx,
          scope,
          scopeHash,
          probe,
          rows.find(row => row.id === ids[probe.id]),
          archive,
        ),
      ),
    )
  const checks = await pinned(plan.pins, historical)
  const issued = plan.originalPins ? await pinned(plan.originalPins, true) : checks
  const snapshotId = 'design:' + hash(issued.map(c => c.evidenceHash)).slice(7)
  return { origin, checks, snapshotId, environmentId, ...(plan.loadResources && { loadResources: true }) }
}

function readyForUse(
  design: JourneyDesign,
  scope: DesignScope,
): design is JourneyDesign & { planJson: string; environmentId: string } {
  return (
    design.contractVersion === 1 &&
    design.targetProjectId === scope.targetProjectId &&
    design.discoveryRevisionId === scope.discoveryRevisionId &&
    design.status === 'READY' &&
    design.pendingOperation === null &&
    !!design.environmentId &&
    !!design.planJson
  )
}

async function checkedDesignSource(input: DesignScope, tx: Db) {
  const { journeyId, targetProjectId, discoveryRevisionId } = input
  const scope = { journeyId, targetProjectId, discoveryRevisionId }
  const design = await tx.journeyDesign.findUnique({
    where: { journeyId },
    include: { journey: { include: { activeDiscoveryRevision: true } } },
  })
  if (!design) return null
  const revision = design.journey.activeDiscoveryRevision
  if (
    !revision ||
    !readyForUse(design, scope) ||
    revision.id !== discoveryRevisionId ||
    (await tx.journeyDesignQuestion.count({ where: { ...scope, open: true } }))
  )
    blocked()
  const plan = planSchema.parse(JSON.parse(design.planJson))
  const { origin, scopeHash } = await designContext(design.journey, revision, design.environmentId, tx)
  if (design.scopeHash !== scopeHash || plan.approval !== revision.analysisApprovalContentHash) blocked()
  return { origin, scopeHash, plan, environmentId: design.environmentId }
}

/** Rebuild the live recheck and compare with the exact original, without rewriting any reviewed pin. */
export async function assertDesignRecheck(input: DesignScope, tx: Db) {
  const { journeyId, targetProjectId, discoveryRevisionId } = input
  const scope = { journeyId, targetProjectId, discoveryRevisionId }
  const design = await tx.journeyDesign.findUnique({ where: { journeyId }, include: { journey: true } })
  if (!design) return
  const plan = planSchema.parse(JSON.parse(design.planJson ?? 'null'))
  const issued = plan.recheck
  if (
    !issued ||
    design.status !== 'READY' ||
    !design.scopeHash ||
    design.targetProjectId !== targetProjectId ||
    design.discoveryRevisionId !== discoveryRevisionId ||
    issued.portfolioId !== design.journey.activeScenarioPortfolioRevisionId
  )
    blocked()
  const seal = await tx.journeyDesignCheckpoint.findFirst({
    where: {
      ...scope,
      operation: 'preparation_recheck',
      status: 'VERIFIED',
      detailJson: json({ portfolioId: issued.portfolioId, pinsHash: hash(issued.pins) }),
    },
  })
  if (!seal) blocked()
  const rows = await tx.journeyVerification.findMany({
    where: { ...scope, id: { in: [...Object.values(plan.pins), ...Object.values(issued.pins)] } },
  })
  for (const probe of plan.probes) {
    const reviewed = rows.find(row => row.id === plan.pins[probe.id])
    const fresh = rows.find(row => row.id === issued.pins[probe.id])
    if (
      !reviewed ||
      !fresh ||
      reviewed.runId === fresh.runId ||
      reviewed.id === fresh.id ||
      reviewed.claimRevisionId !== fresh.claimRevisionId ||
      json(JSON.parse(reviewed.resultJson).bindings) !== json(JSON.parse(fresh.resultJson).bindings)
    )
      blocked()
    await verifyPin(tx, scope, design.scopeHash, probe, fresh)
  }
}
