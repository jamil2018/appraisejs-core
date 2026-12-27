import type { Prisma, PrismaClient, QualityJourney, QualityJourneyDiscoveryRevision } from '@prisma/client'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { freezeJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { checkBrowserScope, readBrowserGrant } from './analysis-browser-grant'
import { designProof } from './journey-design-gates'
import {
  blocked,
  checkpoint,
  planSchema,
  reviewedDesignContext,
  verifyPin,
  type RunScope,
} from './journey-design-knowledge'
import { pendingInteraction, runDesignInspection } from './journey-design-inspection'
import { exactReviewedScenarioRevision, verifiedApprovalChain } from './prepared-scenario-approval'
import { readCompletedInternalDiscovery } from './quality-journey-discovery-service'

type Db = Prisma.TransactionClient
type Selection = {
  manifestJson: string
  preparedCapsuleId: string
  scenarioRevisionId: string
  capsuleHash: string
  manifestHash: string
}
type Request = { journeyId: string; targetProjectId: string; cycleId: string; expectedStateHash: string }
const changed =
  'The approved retry or browser access changed. Cancel this run and review the requirements and permissions again.'

async function loadCycle(tx: Db, journey: QualityJourney, id: string) {
  const scope = { journeyId: journey.id, targetProjectId: journey.targetProjectId }
  return tx.qualityJourneyExecutionCycle.findFirstOrThrow({
    where: { ...scope, id, cycleId: journey.activeCycleId },
    include: { consents: true, successorRerunProposals: true, targetProject: true },
  })
}
type Cycle = Awaited<ReturnType<typeof loadCycle>>
async function checkTarget(tx: Db, cycle: Cycle, frozen: Selection[]) {
  const environment = await tx.environment.findFirstOrThrow({
    where: { id: cycle.environmentId, targetProjectId: cycle.targetProjectId, archivedAt: null },
  })
  if (
    cycle.browserEngine !== 'CHROMIUM' ||
    !frozen.length ||
    hash(frozen) !== cycle.preparedCapsulesHash ||
    cycle.targetProject.fingerprint !== cycle.targetFingerprint ||
    freezeJourneyExecutionEnvironment(environment, cycle.targetProject.kind).hash !== cycle.environmentSnapshotHash
  )
    blocked(changed)
}
function reviewedRetry(cycle: Cycle, frozen: Selection[]) {
  const [approval] = cycle.successorRerunProposals

  if (
    !approval ||
    cycle.successorRerunProposals.length !== 1 ||
    approval.status !== 'STARTED' ||
    !approval.approvedAt ||
    approval.sourceExecutionCycleId !== cycle.predecessorExecutionCycleId ||
    approval.journeyId !== cycle.journeyId ||
    approval.targetProjectId !== cycle.targetProjectId ||
    approval.selectedScenariosJson !== json(frozen.map(x => x.scenarioRevisionId).sort())
  )
    blocked(changed)
  return approval
}
function confirmed(consent: Cycle['consents'][number]) {
  return consent.status === 'CONSUMED' && consent.grantedAt && consent.usedAt && !consent.revokedAt
}

function consumedConsent(cycle: Cycle, frozen: Selection[]) {
  const [consent] = cycle.consents

  if (
    !consent ||
    cycle.consents.length !== 1 ||
    consent.journeyId !== cycle.journeyId ||
    consent.targetProjectId !== cycle.targetProjectId ||
    consent.grantSource !== 'UI' ||
    !confirmed(consent) ||
    hash(JSON.parse(consent.scopeJson)) !== consent.scopeHash ||
    json(JSON.parse(consent.scopeJson).preparedRuntimeCapsuleIds) !== json(frozen.map(x => x.preparedCapsuleId))
  )
    blocked(changed)
  return consent
}
async function retrySelection(tx: Db, journey: QualityJourney, id: string) {
  const scope = { journeyId: journey.id, targetProjectId: journey.targetProjectId }
  const cycle = await loadCycle(tx, journey, id)
  const frozen: Selection[] = JSON.parse(cycle.preparedCapsulesJson)
  await checkTarget(tx, cycle, frozen)
  const approval = reviewedRetry(cycle, frozen)
  const consent = consumedConsent(cycle, frozen)
  if (!cycle.predecessorExecutionCycleId) blocked(changed)
  const source = await tx.qualityJourneyExecutionCycle.findFirstOrThrow({
    where: { ...scope, id: cycle.predecessorExecutionCycleId },
    include: { evidenceReceipts: true },
  })
  const selected = JSON.parse(source.preparedCapsulesJson) as Selection[]
  const child = await tx.qualityJourneyCycle.findFirstOrThrow({
    where: { journeyId: scope.journeyId, id: cycle.cycleId, predecessorCycleId: source.cycleId },
  })
  if (
    !['COMPLETED', 'CANCELLED'].includes(source.status) ||
    child.scopeJson !==
      json({ rerunProposalId: approval.id, selectedPreparedCapsuleIds: frozen.map(x => x.preparedCapsuleId) })
  )
    blocked(changed)
  if (
    hash(selected) !== source.preparedCapsulesHash ||
    json(
      selected
        .filter(s => frozen.some(f => f.preparedCapsuleId === s.preparedCapsuleId))
        .sort((a, b) => a.preparedCapsuleId.localeCompare(b.preparedCapsuleId)),
    ) !== json(frozen) ||
    approval.proposalHash !==
      hash({
        reportRevisionId: approval.reportRevisionId,
        reportHash: approval.reportHash,
        sourceCycleId: source.id,
        sourceEvidenceReceiptIds: source.evidenceReceipts.map(e => e.id).sort(),
        selectedScenarioRevisionIds: JSON.parse(approval.selectedScenariosJson),
        reason: approval.reason,
      })
  )
    blocked(changed)
  return { cycle, approval, consent, frozen, scope }
}

async function selectedProbes(tx: Db, selection: Awaited<ReturnType<typeof retrySelection>>, portfolioId: string) {
  const { scope, frozen } = selection
  const ids = new Set<string>()
  for (const item of frozen) {
    const capsule = await tx.qualityJourneyPreparedRuntimeCapsule.findFirstOrThrow({
      where: {
        ...scope,
        id: item.preparedCapsuleId,
        capsuleHash: item.capsuleHash,
        manifestHash: item.manifestHash,
        manifestJson: item.manifestJson,
        status: 'PREPARED',
      },
      include: { materialization: { include: { scenarioRevision: true } } },
    })
    const material = capsule.materialization
    const scenario = exactReviewedScenarioRevision(material.scenarioRevision)
    const proof = scenario && designProof(scenario)
    if (
      !proof ||
      material.portfolioRecordId !== portfolioId ||
      scenario.scenarioRevisionId !== item.scenarioRevisionId ||
      !(await verifiedApprovalChain(tx, scope, material.decisionId))
    )
      blocked(changed)
    ids.add(proof.verificationId)
    if (proof.searchSetup) ids.add(proof.searchSetup.verificationId)
  }
  return ids
}

async function checkGrant(tx: Db, selection: Awaited<ReturnType<typeof retrySelection>>, originalCycleId: string) {
  const { cycle, scope } = selection
  const grant = await readBrowserGrant(tx, scope)
  if (
    !grant ||
    grant.cycleId !== originalCycleId ||
    grant.grant.environmentId !== cycle.environmentId ||
    grant.grant.sessionId ||
    !grant.grant.recheck
  )
    blocked(changed)
  await checkBrowserScope(tx, scope, grant.grant)
  return grant
}

async function approvedPlan(
  tx: Db,
  journey: QualityJourney,
  revision: QualityJourneyDiscoveryRevision,
  design: import('@prisma/client').JourneyDesign,
  selection: Awaited<ReturnType<typeof retrySelection>>,
) {
  const { scope } = selection
  const portfolio = await tx.qualityJourneyScenarioPortfolioRevision.findFirstOrThrow({
    where: {
      ...scope,
      id: journey.activeScenarioPortfolioRevisionId ?? '',
      discoveryRevisionId: revision.id,
      cycleId: revision.cycleId,
      discoveryCompletionHash: revision.completionHash ?? '',
    },
  })
  const original = await readCompletedInternalDiscovery(journey, tx, portfolio.cycleId)
  const grant = await checkGrant(tx, selection, portfolio.cycleId)
  const plan = planSchema.parse(JSON.parse(design.planJson ?? 'null'))
  if (
    original.revision.id !== revision.id ||
    plan.approval !== revision.analysisApprovalContentHash ||
    plan.recheck?.portfolioId !== portfolio.id ||
    design.contractVersion !== 1
  )
    blocked(changed)
  return { portfolio, plan, grant }
}

// The portfolio pins its original discovery forever. Each retry gets an independent
// observation run, permission and completion seal keyed by its execution identity.
async function discoveryScope(tx: Db, journey: QualityJourney, revision: QualityJourneyDiscoveryRevision, id: string) {
  const selection = await retrySelection(tx, journey, id)
  const { cycle, scope, approval, consent } = selection
  const design = await tx.journeyDesign.findFirstOrThrow({
    where: { ...scope, discoveryRevisionId: revision.id, environmentId: cycle.environmentId },
  })
  const { portfolio, plan, grant } = await approvedPlan(tx, journey, revision, design, selection)
  const context = await reviewedDesignContext(journey, revision, cycle.environmentId, tx)
  const ids = await selectedProbes(tx, selection, portfolio.id)
  const probes = plan.probes.filter(p => ids.has(plan.pins[p.id]))
  if (context.scopeHash !== design.scopeHash || !probes.length || probes.length !== ids.size) blocked(changed)
  const run = { ...scope, discoveryRevisionId: revision.id, runId: id }
  const binding = hash({
    run,
    cycle: cycle.cycleId,
    scope: cycle.preparedCapsulesHash,
    approval: approval.proposalHash,
    consent: consent.scopeHash,
    portfolio: portfolio.contentHash,
    discovery: revision.completionHash,
    grant: grant.hash,
    plan,
    probes,
  })
  return { run, binding, design, context, probes, plan, cycle, consent, grant }
}

type Discovery = Awaited<ReturnType<typeof discoveryScope>>
async function verifyFreshPins(tx: Db, d: Discovery) {
  const { runId, ...scope } = d.run
  const rows = await tx.journeyVerification.findMany({ where: d.run })
  if (rows.length !== d.probes.length) blocked(changed)
  return Promise.all(
    d.probes.map(async probe => {
      const reviewed = await tx.journeyVerification.findFirstOrThrow({ where: { ...scope, id: d.plan.pins[probe.id] } })
      const fresh = rows.find(row => row.probeId === probe.id)
      const before = await verifyPin(tx, scope, d.context.scopeHash, probe, reviewed)
      const after = await verifyPin(tx, scope, d.context.scopeHash, probe, fresh)
      if (
        !fresh ||
        reviewed.runId === runId ||
        before.claimRevisionId !== after.claimRevisionId ||
        json(before.bindings) !== json(after.bindings) ||
        before.signal !== after.signal ||
        before.subject !== after.subject
      )
        blocked(changed)
      return { id: fresh.id, evidenceHash: after.evidenceHash }
    }),
  )
}

function retryDiscoveryArtifact(d: Discovery, pins: Awaited<ReturnType<typeof verifyFreshPins>>) {
  const { journeyId, targetProjectId, discoveryRevisionId, runId } = d.run
  const id = 'retry_discovery_' + runId
  const identity = { journeyId, targetProjectId, cycleId: d.cycle.cycleId, kind: 'RERUN_DISCOVERY', artifactId: id }
  const record = {
    ...identity,
    status: 'COMPLETED',
    executionCycleId: runId,
    reviewedDiscoveryRevisionId: discoveryRevisionId,
    binding: d.binding,
    pins,
  }
  return { ...identity, id, identityKey: id, artifactJson: json(record), contentHash: hash(record) }
}

export async function completedRerunContext(
  tx: Db,
  journey: QualityJourney,
  revision: QualityJourneyDiscoveryRevision,
) {
  const cycle = await tx.qualityJourneyExecutionCycle.findFirstOrThrow({
    where: { journeyId: journey.id, targetProjectId: journey.targetProjectId, cycleId: journey.activeCycleId },
  })
  const d = await discoveryScope(tx, journey, revision, cycle.id)
  if (journey.stage === 'EXECUTION') assertLive(d, journey)
  else if (!['TRIAGE', 'REPORT_REVIEW'].includes(journey.stage) || !['COMPLETED', 'CANCELLED'].includes(cycle.status))
    blocked(changed)
  const pins = await verifyFreshPins(tx, d)
  if (!(await tx.qualityJourneyArtifact.findFirst({ where: retryDiscoveryArtifact(d, pins) }))) blocked(changed)
  for (const [status, detail] of [
    ['AUTHORIZED', { binding: d.binding }],
    ['COMPLETED', { binding: d.binding, pins }],
  ] as const) {
    if (
      !(await tx.journeyDesignCheckpoint.findFirst({
        where: { ...d.run, operation: 'rerun_discovery', status, detailJson: json(detail) },
      }))
    )
      blocked(changed)
  }
  return d.context
}

function assertLive(d: Discovery, journey: QualityJourney) {
  if (
    journey.status !== 'ACTIVE' ||
    journey.stage !== 'EXECUTION' ||
    journey.stateHash !== d.cycle.stateHash ||
    !['RESERVED', 'RUNNING'].includes(d.cycle.status) ||
    (d.consent.expiresAt && d.consent.expiresAt <= new Date()) ||
    JSON.parse(journey.blockerIdsJson).length ||
    JSON.parse(journey.unresolvedQuestionIdsJson).length
  )
    blocked(changed)
}

async function validateRetryInspection(
  tx: Db,
  journey: QualityJourney,
  revision: QualityJourneyDiscoveryRevision,
  run: RunScope,
) {
  const d = await discoveryScope(tx, journey, revision, run.runId)
  assertLive(d, journey)
  if (
    d.cycle.status !== 'RESERVED' ||
    !(await tx.journeyDesignCheckpoint.findFirst({
      where: { ...run, operation: 'rerun_discovery', status: 'AUTHORIZED', detailJson: json({ binding: d.binding }) },
    }))
  )
    blocked(changed)
  return d
}

async function requireQueued(tx: Db, { cycle, design }: Discovery) {
  if (
    cycle.status !== 'RESERVED' ||
    design.status !== 'READY' ||
    design.pendingOperation ||
    (await tx.qualityJourneyExecutionTestRun.count({
      where: {
        executionCycleId: cycle.id,
        OR: [{ status: { not: 'RESERVED' } }, { testRun: { status: { not: 'QUEUED' } } }],
      },
    }))
  )
    blocked(changed)
}

export async function authorizeRetryDiscovery(input: Request, client: PrismaClient) {
  const { journeyId, targetProjectId, expectedStateHash } = input
  const r = await client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirstOrThrow({
      where: { id: journeyId, targetProjectId, stateHash: expectedStateHash },
      include: { activeDiscoveryRevision: true, currentCoordinatorSession: true },
    })
    const owner = journey.currentCoordinatorSession
    if (
      !owner ||
      owner.generation === null ||
      owner.ownerPrincipalId !== 'appraise-local:' + targetProjectId ||
      !journey.activeDiscoveryRevision
    )
      blocked(changed)
    const d = await discoveryScope(tx, journey, journey.activeDiscoveryRevision, input.cycleId)
    assertLive(d, journey)
    const { design, cycle, run, plan, probes, binding } = d
    await requireQueued(tx, d)
    if (await tx.journeyDesignCheckpoint.findFirst({ where: { ...run, operation: 'rerun_discovery' } })) {
      await completedRerunContext(tx, journey, journey.activeDiscoveryRevision)
      return
    }
    // These permissions belong to the approved portfolio. The new explicit decision
    // below is scoped to the selected actions and the reserved successor only.
    if (
      await pendingInteraction(
        tx,
        { journeyId, targetProjectId },
        {
          managedWorkerProvider: journey.managedWorkerProvider,
          managedChatGptAccountKey: journey.managedChatGptAccountKey,
          activeCycleId: d.grant.cycleId,
        },
        plan.approval,
        probes,
      )
    )
      blocked(changed)
    const saved = await tx.journeyDesign.updateMany({
      where: { journeyId, targetProjectId, status: 'READY', version: design.version, pendingOperation: null },
      data: { status: 'RUNNING', runId: run.runId, version: { increment: 1 } },
    })
    if (saved.count !== 1) blocked(changed)
    await checkpoint(tx, run, 'rerun_discovery', 'AUTHORIZED', { binding })
    return {
      ...d.context,
      run,
      environmentId: cycle.environmentId,
      plan: { ...plan, probes, recheck: { portfolioId: plan.recheck!.portfolioId, pins: {} } },
      expectedStateHash,
      ownerId: owner.id,
      generation: owner.generation,
      retry: { validate: validateRetryInspection, finish: finishRetryInspection },
    }
  })
  return async () => {
    if (r) await runDesignInspection(r, client)
  }
}

async function finishRetryInspection(tx: Db, run: RunScope) {
  const journey = await tx.qualityJourney.findUniqueOrThrow({
    where: { id: run.journeyId },
    include: { activeDiscoveryRevision: true },
  })
  if (!journey.activeDiscoveryRevision) blocked()
  const d = await validateRetryInspection(tx, journey, journey.activeDiscoveryRevision, run)
  const pins = await verifyFreshPins(tx, d)
  await tx.qualityJourneyArtifact.create({ data: retryDiscoveryArtifact(d, pins) })
  await checkpoint(tx, run, 'rerun_discovery', 'COMPLETED', { binding: d.binding, pins })
}
