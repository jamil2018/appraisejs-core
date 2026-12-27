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
import { designOutcome } from './journey-design-outcomes'
import { expectedTextSelector } from '../../../packages/cucumber-runtime/src/verified-run'
import { interactionSignals, needsInteractionPermission, emptyResultSelector } from './journey-observer-document'

type Db = Prisma.TransactionClient
export type DesignScope = { journeyId: string; targetProjectId: string; discoveryRevisionId: string }
export type RunScope = DesignScope & { runId: string }
export const planSchema = z
  .object({
    probes: z.array(designProbeSchema).min(1).max(16),
    allowSearch: z.boolean(),
    loadResources: z.literal(true).optional(),
    pins: z.record(z.string(), z.string()),
    approval: z.string(),
    originalPins: z.record(z.string(), z.string()).optional(),
    recheck: z
      .object({
        portfolioId: z.string(),
        pins: z.record(z.string(), z.string()),
        answers: z.record(z.string(), z.string()).optional(),
      })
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
  if (revision.cycleId !== journey.activeCycleId) blocked()
  return reviewedDesignContext(journey, revision, environmentId, tx)
}

export async function reviewedDesignContext(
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
    ...(p.fieldName && { fieldName: p.fieldName, pressEnter: !!p.pressEnter, retainQuery: !!p.retainQuery }),
    ...(p.targetRole && { targetRole: p.targetRole }),
    control: p.kind === 'inspect' ? p.expected : null,
  })
}

/**
 * A verified check always shows the exact text a person approved. A result saved for other text on the same control
 * answers another question, so it is neither a candidate nor a contradiction.
 */
export async function lookupCandidate(tx: Db, targetProjectId: string, scopeHash: string, probe: DesignProbe) {
  return tx.journeyProductClaim.findFirst({
    where: {
      targetProjectId,
      scopeHash,
      subjectKey: subjectKey(probe),
      ...(probe.kind !== 'fill' && probe.expected && { signal: probe.expected }),
    },
    orderBy: { revision: 'desc' },
  })
}

const transitions = {
  inspect: [],
  activate: ['activate'],
  type: ['fill'],
  fill: ['fill'],
  search: ['fill', 'submit'],
  empty: ['fill', 'submit'],
  blank: ['fill', 'submit'],
  detail: ['fill', 'submit', 'open'],
} as const

// The observer binds the exact relative address. Snapshots contain only its pathname.
function finalRoute(probe: DesignProbe, { destination, mode, submit }: ObserverCheck['bindings']) {
  if (
    mode !== undefined &&
    (!['search', 'empty', 'blank', 'detail'].includes(probe.kind) ||
      !['native', 'keyboard', 'live'].includes(mode) ||
      (mode === 'live' && (!probe.live || submit !== undefined)) ||
      (mode === 'keyboard' && submit !== undefined))
  )
    blocked()
  if (probe.live && (mode !== 'live' || submit !== undefined || destination !== undefined)) blocked()
  const expected = probe.detailRoute ?? probe.route
  if (destination === undefined) return expected
  const origin = 'https://scope.invalid'
  const url = URL.parse(destination, origin)
  if (
    !url ||
    !destination.startsWith('/') ||
    destination.startsWith('//') ||
    url.origin !== origin ||
    destination !== url.pathname + url.search + url.hash ||
    (url.pathname !== expected && !['activate', 'search', 'empty'].includes(probe.kind))
  )
    blocked()
  return url.pathname
}

function verifyControls(
  probe: DesignProbe,
  check: ObserverCheck,
  before: ObserverObservation,
  after: ObserverObservation,
) {
  const target = before.tree.find(n => n.ref === check.targetRef)
  const signal = after.tree.find(n => n.ref === check.signalRef)
  if (
    !target?.enabled ||
    !signal?.enabled ||
    !target.locator ||
    !signal.locator ||
    target.locator !== (probe.kind === 'inspect' ? check.bindings.result : check.bindings.field) ||
    (probe.kind === 'fill'
      ? signal.locator !== check.bindings.field
      : signal.name !== probe.expected || signal.name !== check.signal || signal.locator !== check.bindings.result)
  )
    blocked()
  if (probe.kind !== 'activate' && probe.kind !== 'type') {
    if (
      check.bindings.permission !== undefined ||
      (probe.fieldName &&
        (target.name !== probe.fieldName || target.region !== probe.region || target.role !== 'searchbox')) ||
      (probe.targetRole &&
        (target.role !== probe.targetRole || target.region !== probe.region || target.name !== probe.expected))
    )
      blocked()
    return
  }
  const targets = before.tree.filter(
    n => n.role === probe.targetRole && n.name === probe.fieldName && n.region === probe.region,
  )
  const signals = interactionSignals(after, probe.expected)
  if (
    check.subject !== probe.fieldName ||
    check.bindings.permission !== expectedPermission(probe, check) ||
    targets.length !== 1 ||
    targets[0] !== target ||
    interactionSignals(before, probe.expected).length ||
    signals.length !== 1 ||
    signals[0] !== signal
  )
    blocked()
}

/** A person allowed typing personal details, or the run asks about the change that this action sends. */
function expectedPermission(probe: DesignProbe, check: ObserverCheck) {
  if (check.effect) return 'ask'
  if (!probe.fieldName || !needsInteractionPermission(probe.fieldName)) return
  // Clicks were approved in advance before runs could ask. Their saved evidence stays valid.
  return probe.kind === 'type' || check.bindings.permission === 'approved' ? 'approved' : undefined
}

// These findings describe a completed action with an unmet assertion.
// No inaccessible page, unknown effect, missing input or partial capture qualifies.
export function canTestOutcome(probe: DesignProbe, check: ObserverCheck) {
  if (
    !probe.fieldName ||
    !probe.expected ||
    probe.expected.includes('>>') ||
    !check.targetRef ||
    !check.bindings.field ||
    !check.afterId ||
    !check.beforeId ||
    !['search', 'empty', 'activate', 'type'].includes(probe.kind)
  )
    return false
  if (check.status === 'UNRESOLVED' && check.reason === 'SIGNAL_NOT_FOUND') return true
  if (check.reason === 'ASKS_DURING_RUN')
    return check.status === 'UNRESOLVED' && !!check.effect && ['activate', 'type'].includes(probe.kind)
  if (probe.kind !== 'empty') return false
  return (
    (check.status === 'MISMATCH' && check.reason === 'EMPTY_MESSAGE_CHANGED') ||
    (check.status === 'UNRESOLVED' &&
      check.reason === 'OPAQUE_REQUEST_BLOCKED' &&
      !!check.bindings.destination &&
      check.signal.startsWith('Saw “'))
  )
}

function assertionBindings(probe: DesignProbe, check: ObserverCheck) {
  return {
    ...check.bindings,
    result: expectedTextSelector(probe.expected!),
    ...(probe.kind === 'empty' && { emptyResults: emptyResultSelector(check.bindings) }),
  }
}
function actionSubject(probe: DesignProbe) {
  const action = probe.kind === 'activate' ? 'Clicked ' : probe.kind === 'type' ? 'Typed in ' : 'Submitted '
  const index = probe.criterionIndices?.[0]
  return (index === undefined ? '' : 'Criterion ' + (index + 1) + ' · ') + action + probe.fieldName
}
function actionKey(scope: DesignScope, probe: DesignProbe) {
  return hash({ journey: scope.journeyId, revision: scope.discoveryRevisionId, action: hash(probe) })
}
const actionSignal = 'Action observed. The test must check the approved result.'

async function readEvidence(
  tx: Db,
  scope: RunScope,
  scopeHash: string,
  check: ObserverCheck,
  probe: DesignProbe,
  actionOnly = false,
) {
  const destination = finalRoute(probe, check.bindings)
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
      (row.route !== probe.route && (id !== check.afterId || row.route !== destination)) ||
      state.signature !== row.signature ||
      state.generation !== row.generation ||
      state.capturedAt !== row.capturedAt.toISOString() ||
      row.captureVersion !== 1
    )
      blocked()
    return state
  })
  if (check.status === 'VERIFIED' || actionOnly) {
    if (
      !states.length ||
      states.some(
        s =>
          !s.complete &&
          !(
            s.visibilityOnly === true &&
            !s.transition &&
            probe.kind === 'inspect' &&
            check.reason === 'VISIBLE_ON_PARTIAL_PAGE' &&
            s.tree.some(
              n =>
                n.role !== 'text' &&
                n.enabled &&
                n.ref === check.targetRef &&
                n.ref === check.signalRef &&
                n.name === probe.expected &&
                (!probe.region || n.region === probe.region) &&
                !!n.locator &&
                n.locator === check.bindings.result,
            )
          ),
      ) ||
      !states.some(s => s.id === check.beforeId && s.route === probe.route) ||
      !states.some(s => s.id === check.afterId && s.route === destination) ||
      (probe.kind !== 'inspect' && (states.length < 2 || check.beforeId === check.afterId))
    )
      blocked()
    const events = await tx.journeyDesignCheckpoint.findMany({ where: { ...scope, status: 'DONE' } })
    const actions = events.filter(event => JSON.parse(event.detailJson).probeId === probe.id).map(e => e.operation)
    const required = probe.live ? (probe.initialQuery ? ['fill', 'fill'] : ['fill']) : transitions[probe.kind]
    if (actionOnly && check.status !== 'VERIFIED') {
      const before = states[0]
      const matches = before.tree.filter(
        n => n.name === probe.fieldName && n.region === probe.region && n.role === (probe.targetRole ?? 'searchbox'),
      )
      const target = matches[0]
      const local = probe.kind === 'activate' || probe.kind === 'type'
      if (
        !canTestOutcome(probe, check) ||
        matches.length !== 1 ||
        !target.enabled ||
        target.ref !== check.targetRef ||
        target.locator !== check.bindings.field ||
        check.bindings.permission !== (local ? expectedPermission(probe, check) : undefined) ||
        states[1]?.transition?.targetRef !== target.ref ||
        (required[0] === 'fill' && !states[1]?.transition?.inputAccepted) ||
        required.some(op => !events.some(e => e.operation === op && JSON.parse(e.detailJson).probeId === probe.id))
      )
        blocked()
    } else verifyControls(probe, check, states[0], states.at(-1)!)
    if (
      states.length !== required.length + (probe.live ? 2 : 1) ||
      states[0].id !== check.beforeId ||
      states.at(-1)?.id !== check.afterId ||
      (probe.live && (states.at(-1)?.transition || states.at(-1)?.route !== states.at(-2)?.route)) ||
      required.some((action, i) => {
        const transition = states[i + 1].transition
        return (
          !actions.includes(action) ||
          !transition ||
          transition.action !== action ||
          transition.beforeId !== states[i].id ||
          ((i === 0 || probe.live) && transition.targetRef !== check.targetRef) ||
          !states[i].tree.some(
            n =>
              n.enabled &&
              n.ref === transition.targetRef &&
              (action !== 'submit' || n.locator === (check.bindings.submit ?? check.bindings.field)),
          ) ||
          (action === 'fill' && (!transition.inputAccepted || transition.documentChanged)) ||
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
async function disputed(tx: Db, scope: DesignScope, scopeHash: string, claim: { id: string; signal: string }) {
  const where = { targetProjectId: scope.targetProjectId, scopeHash, claimRevisionId: claim.id }
  const conflicts = await tx.journeyVerification.findMany({
    where: { ...where, status: { in: ['MISMATCH', 'INVALIDATED'] } },
    orderBy: { checkedAt: 'desc' },
  })
  const conflict = conflicts.find(row => {
    if (row.reason !== 'STORED_CLAIM_DIFFERS') return true
    // Earlier versions also saved a conflict when another Journey had verified different approved text.
    const check: ObserverCheck = JSON.parse(row.resultJson)
    return check.status !== 'VERIFIED' || check.signal === claim.signal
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
  attempts = 1,
) {
  if (check.probeId !== probe.id) blocked()
  const { evidenceHash, states } = await readEvidence(tx, scope, scopeHash, check, probe)
  const { journeyId, targetProjectId, discoveryRevisionId } = scope
  const prior = await lookupCandidate(tx, targetProjectId, scopeHash, probe)
  const reviewedAction = reviewed?.status === 'ACTION_OBSERVED'
  const actionCandidate = canTestOutcome(probe, check) && states.length > 0 && states.every(s => s.complete)
  const sameAction =
    reviewed &&
    (actionCandidate || reviewedAction) &&
    json(assertionBindings(probe, JSON.parse(reviewed.resultJson))) === json(assertionBindings(probe, check))
  if ((actionCandidate && (!reviewed || sameAction)) || (sameAction && reviewedAction && check.status === 'VERIFIED')) {
    const evidence = await readEvidence(tx, scope, scopeHash, check, probe, true)
    const subject = actionSubject(probe)
    const subjectKey = actionKey(scope, probe)
    // An action claim is Journey-local and cannot be looked up as a successful outcome.
    const claim = reviewedAction
      ? await tx.journeyProductClaim.findFirstOrThrow({
          where: { id: reviewed.claimRevisionId!, targetProjectId, scopeHash, subjectKey },
        })
      : await tx.journeyProductClaim.create({
          data: {
            id: randomUUID(),
            journeyId,
            targetProjectId,
            scopeHash,
            subjectKey,
            revision: 1,
            subject,
            action: probe.kind,
            signal: actionSignal,
            reason: 'ACTION_OBSERVED',
            observationIdsJson: json(check.observationIds),
          },
        })
    const verification = await tx.journeyVerification.create({
      data: {
        ...scope,
        id: randomUUID(),
        scopeHash,
        probeId: probe.id,
        probeHash: hash(probe),
        claimRevisionId: claim.id,
        status: 'ACTION_OBSERVED',
        reason: check.reason,
        evidenceHash: evidence.evidenceHash,
        observationIdsJson: json(check.observationIds),
        resultJson: json(check),
      },
    })
    await checkpoint(tx, scope, 'verify_product_knowledge', 'ACTION_OBSERVED', {
      verificationId: verification.id,
      probeId: probe.id,
      attempts,
    })
    if (check.status !== 'VERIFIED')
      await checkpoint(
        tx,
        scope,
        check.reason === 'ASKS_DURING_RUN'
          ? 'change_held'
          : check.reason === 'OPAQUE_REQUEST_BLOCKED'
            ? 'check_interrupted'
            : 'potential_regression',
        'ACTION_OBSERVED',
        { probeId: probe.id, reason: check.reason, verificationId: verification.id },
      )
    return verification
  }
  const key = { journeyId, discoveryRevisionId, probeId: probe.id }
  const question = await tx.journeyDesignQuestion.findUnique({ where: { journeyId_discoveryRevisionId_probeId: key } })
  const answered = !!question && !question.open && (!reviewed || question.verificationId === answeredVerificationId)
  const changing = !reviewed && answered && question.choice === 'Expected change'
  const matching = prior && prior.subject === check.subject && prior.signal === check.signal
  const dispute = prior && (await disputed(tx, scope, scopeHash, prior))
  const rechecked = question && !question.open && !question.choice && question.reason !== 'BINDING_CHANGED'
  const reconciled =
    matching && dispute && (rechecked || (answered && (question.choice === 'Different context or data' || !!reviewed)))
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
    // Results for other text on this control share its revision numbers.
    const latest = await tx.journeyProductClaim.aggregate({
      where: { targetProjectId, scopeHash, subjectKey: subjectKey(probe) },
      _max: { revision: true },
    })
    claim = await tx.journeyProductClaim.create({
      data: {
        id: randomUUID(),
        journeyId,
        targetProjectId,
        scopeHash,
        subjectKey: subjectKey(probe),
        revision: (latest._max.revision ?? 0) + 1,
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
    const disposition = designOutcome(reason, status, states.length > 0 && states.every(state => state.complete))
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
    await checkpoint(
      tx,
      scope,
      disposition === 'regression' ? 'potential_regression' : 'check_interrupted',
      disposition.toUpperCase(),
      { probeId: probe.id, verificationId: verification.id, reason, attempts },
    )
    logManagedJourney('design.finding', trace)
  }
  await checkpoint(tx, scope, 'verify_product_knowledge', status, {
    verificationId: verification.id,
    attempts,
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
    !['VERIFIED', 'ACTION_OBSERVED'].includes(row.status) ||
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

function searchFieldEvidence(
  probe: DesignProbe,
  check: ObserverCheck,
  states: Awaited<ReturnType<typeof readEvidence>>['states'],
) {
  const fields = states
    .find(s => s.id === check.afterId)
    ?.tree.filter(node => node.region === probe.region && node.role === 'searchbox')
  return {
    ...(probe.kind === 'empty' &&
      fields?.length === 1 &&
      fields[0].enabled &&
      fields[0].name === probe.fieldName &&
      fields[0].locator === check.bindings.field && { reusableSearchField: true }),
  }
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
  if (row.status === 'ACTION_OBSERVED') {
    const check: ObserverCheck = JSON.parse(row.resultJson)
    const subject = actionSubject(probe)
    if (
      check.probeId !== probe.id ||
      row.reason !== check.reason ||
      row.observationIdsJson !== json(check.observationIds) ||
      (check.status !== 'VERIFIED' && !canTestOutcome(probe, check))
    )
      blocked()
    const claim = await tx.journeyProductClaim.findFirst({
      where: {
        id: row.claimRevisionId,
        journeyId: scope.journeyId,
        targetProjectId: scope.targetProjectId,
        scopeHash,
        subjectKey: actionKey(scope, probe),
        subject,
        signal: actionSignal,
        reason: 'ACTION_OBSERVED',
      },
    })
    const { states, evidenceHash } = await readEvidence(
      tx,
      { ...scope, runId: row.runId },
      scopeHash,
      check,
      probe,
      true,
    )
    if (!claim || row.evidenceHash !== evidenceHash) blocked()
    return {
      id: row.id,
      claimRevisionId: claim.id,
      observationId: check.afterId!,
      evidenceHash,
      subject,
      signal: actionSignal,
      probe,
      tree: states.flatMap(s => s.tree),
      ...searchFieldEvidence(probe, check, states),
      bindings: assertionBindings(probe, check),
    }
  }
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
    (!historical && (await disputed(tx, scope, scopeHash, claim)))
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
    ...searchFieldEvidence(probe, check, states),
    tree: states.flatMap(s => s.tree),
    bindings: check.bindings,
  }
}

// Historical pins authenticate the original grant for a fresh recheck. They can never be returned to a provider.
export async function validateRecheckGrant(input: DesignScope, tx: Db) {
  await loadDesignEvidence(input, tx, true)
}
type ExecutionDesign = DesignScope & {
  verifyRetry?: (
    tx: Db,
    journey: QualityJourney,
    revision: QualityJourneyDiscoveryRevision,
  ) => ReturnType<typeof designContext>
}
export async function readVerifiedDesign(input: ExecutionDesign, tx: Db) {
  return loadDesignEvidence(input, tx, false)
}
async function loadDesignEvidence(input: ExecutionDesign, tx: Db, historical: boolean) {
  // Pins may come from several settled runs. Only the stored verification supplies its observation run.
  const { journeyId, targetProjectId, discoveryRevisionId } = input
  const scope = { journeyId, targetProjectId, discoveryRevisionId }
  const source = await checkedDesignSource(input, tx)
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

function verifiedContext(
  input: ExecutionDesign,
  journey: QualityJourney,
  revision: QualityJourneyDiscoveryRevision,
  environmentId: string,
  tx: Db,
) {
  // Only prepared execution supplies the successor verifier. All other reads
  // continue to require discovery belonging directly to the active cycle.
  return input.verifyRetry && revision.cycleId !== journey.activeCycleId
    ? input.verifyRetry(tx, journey, revision)
    : designContext(journey, revision, environmentId, tx)
}

async function checkedDesignSource(input: ExecutionDesign, tx: Db) {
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
  const { origin, scopeHash } = await verifiedContext(input, design.journey, revision, design.environmentId, tx)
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
      (fresh.status === 'ACTION_OBSERVED'
        ? (reviewed.status === 'ACTION_OBSERVED'
            ? reviewed.claimRevisionId !== fresh.claimRevisionId
            : reviewed.status !== 'VERIFIED') ||
          json(assertionBindings(probe, JSON.parse(reviewed.resultJson))) !==
            json(assertionBindings(probe, JSON.parse(fresh.resultJson)))
        : reviewed.claimRevisionId !== fresh.claimRevisionId ||
          json(JSON.parse(reviewed.resultJson).bindings) !== json(JSON.parse(fresh.resultJson).bindings))
    )
      blocked()
    await verifyPin(tx, scope, design.scopeHash, probe, fresh)
  }
}
