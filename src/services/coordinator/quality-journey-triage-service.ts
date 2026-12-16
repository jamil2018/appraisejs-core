import { coverageGaps } from '@/lib/quality-journey/requirement-coverage'
import { collectExplorePreparationEvidence } from './explore-preparation-evidence'
import {
  exploreTimingRepairProofSchema,
  verifiedAutomationCorrection,
  verifiedExploreRemediation,
} from './explore-timing-repair-contract'
import {
  exploreCatalogIdentity,
  exploreRepairProbeEventId,
  readExploreTimingRepairCandidate,
  verifyExploreTimingRunReports,
} from './explore-timing-repair-proof'
import { withAppManagedWorker } from './app-managed-worker-pool'
import {
  externalQualityJourneyAssignmentFields,
  projectExternalQualityJourneySubmission,
} from './quality-journey-external-submission-input'
import { createHash } from 'node:crypto'
import type {
  Prisma,
  PrismaClient,
  QualityJourney,
  QualityJourneyWorkItem,
  QualityJourneyTriageAssignment,
} from '@prisma/client'
import prisma from '@/config/db-config'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import {
  hashQualityJourneyExecutionValue as hash,
  qualityJourneyTriagePrepareSchema,
  qualityJourneyTriageReadSchema,
  qualityJourneyTriageSubmitSchema,
  qualityJourneyTriageReportSchema,
  qualityJourneyReportReviewSchema,
  type QualityJourneyTriageReport,
} from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import {
  assertCoordinatorMutationSession,
  type CoordinatorSessionBinding,
  type CoordinatorSessionCredentials,
} from './quality-journey-coordinator-session'
import {
  acceptExternalQualityJourneySubmissionInTransaction,
  completeTriagerWorkWithBusinessJoinInTransaction,
  issueQualityJourneySpecializedWorkItemWithBusinessJoinInTransaction,
  publishTriageReportWithBusinessJoinInTransaction,
  setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction,
  submitDurableQualityJourneyCommandWithBusinessJoinInTransaction,
  type ExternalAnalyzerProjectPrincipal,
} from './quality-journey-service'
import {
  compileQualityJourneyTriageInput,
  triageInputArtifacts,
  type TriageInput,
} from './quality-journey-triage-input'
import { registerInternalTriagerReadiness } from './quality-journey-triage-readiness'
import { verifiedCoverage, validateQualityJourneyTriageReport } from './quality-journey-triage-validation'
import { ensureQualityJourneyAutomationForApprovedScenarios } from './quality-journey-automation-service'

import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
  type BeforeJourneyBusinessWrite,
  type QueueAttemptTerminal,
} from './quality-journey-business-write-join'

const idFor = (...parts: string[]) => `qjt_${createHash('sha256').update(json(parts)).digest('hex').slice(0, 24)}`
const conflict = (message: string) => new ServiceError(message, 'CONFLICT')
const externalTriageAdmission = Symbol('external-triage-admission')
type Db = PrismaClient | Prisma.TransactionClient
async function withTransaction<T>(client: Db, effect: (tx: Prisma.TransactionClient) => Promise<T>) {
  return '$transaction' in client ? client.$transaction(effect) : effect(client)
}
async function journeyScope(input: { journeyId: string; targetProjectId: string }, db: Db) {
  const journey = await db.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
  return journey
}

export async function getQualityJourneyTriage(value: unknown, client: PrismaClient = prisma) {
  const input = qualityJourneyTriageReadSchema.parse(value)
  const journey = await journeyScope(input, client)
  const [assignments, reports] = await Promise.all([
    client.qualityJourneyTriageAssignment.findMany({
      where: { journeyId: input.journeyId },
      orderBy: { createdAt: 'asc' },
    }),
    client.qualityJourneyTriageReport.findMany({
      where: { journeyId: input.journeyId },
      include: { review: true },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  return {
    activeReportRevisionId: journey.activeTriageReportId,
    assignments: assignments.map(a => ({
      id: a.id,
      workItemId: a.workItemId,
      executionCycleId: a.executionCycleId,
      inputHash: a.inputHash,
      input: JSON.parse(a.inputJson) as TriageInput,
    })),
    reports: reports.map(r => {
      const report = qualityJourneyTriageReportSchema.parse(JSON.parse(r.reportJson))
      const source = assignments.find(
        a => a.inputHash === report.inputHash && a.executionCycleId === report.executionCycleId,
      )
      const frozen = source ? (JSON.parse(source.inputJson) as TriageInput) : undefined
      const gaps = frozen ? coverageGaps(frozen) : []
      for (const row of report.coverage) {
        const missingProof = row.outcome === 'PASSED' && frozen && !verifiedCoverage(row, frozen)
        if ((row.outcome !== 'NOT_EVALUATED' && !missingProof) || gaps.some(g => g.requirementId === row.requirementId))
          continue
        const statement = frozen?.analysis.content.requirements.find(
          r => r.requirementId === row.requirementId,
        )?.statement
        if (statement)
          gaps.push({
            requirementId: row.requirementId,
            statement,
            reason: missingProof
              ? 'The original report did not verify each approved outcome against a recorded assertion.'
              : row.rationale,
          })
      }
      return {
        id: r.id,
        contentHash: r.contentHash,
        report,
        ...(gaps.length && { gaps }),
        review: r.review
          ? { kind: r.review.kind, feedback: r.review.feedback, successorCycleId: r.review.successorCycleId }
          : null,
      }
    }),
  }
}

async function issueTriage(input: TriageInput, tx: Prisma.TransactionClient, beforeWrite: BeforeJourneyBusinessWrite) {
  const journey = await journeyScope(input, tx)
  if (journey.stage !== 'TRIAGE' || journey.activeCycleId !== input.cycleId)
    throw conflict('Triage assignment requires the active sealed cycle.')
  const inputHash = hash(input)
  const assignmentId = idFor(
    'assignment',
    input.journeyId,
    input.executionCycleId,
    input.predecessorReport?.reportRevisionId ?? 'initial',
  )
  const existing = await tx.qualityJourneyTriageAssignment.findUnique({ where: { id: assignmentId } })
  if (existing) {
    if (existing.inputHash !== inputHash) throw conflict('Triage assignment conflicts with frozen input.')
    return existing
  }
  // Fresh issuance also supersedes legacy work; E2 requires a successor owner.
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
  const item = await issueQualityJourneySpecializedWorkItemWithBusinessJoinInTransaction(
    journey,
    {
      id: idFor('work', assignmentId),
      role: 'TRIAGER',
      inputHash,
      inputArtifacts: triageInputArtifacts(input),
      authorizationScope: {
        allowedTargetRoutes: [],
        allowedResourceIds: [],
        scope: {
          permittedTools: ['artifact.read', 'evidence.read', 'report.propose'],
          permittedCommands: ['work.output.submit'],
          filesystemPaths: [],
          networkOrigins: [],
          credentialGrantIds: [],
          targetAccess: 'NONE',
        },
      },
      completionCriteria: [
        'Attribute every material run outcome or leave it explicitly unresolved.',
        'Bind the complete report to accepted requirements, scenarios and sealed evidence.',
        'Do not consume producer narrative or mutate automation.',
      ],
    },
    tx,
    beforeWrite,
  )
  // Legacy generic items never become accepted report authority.
  const legacy = await tx.qualityJourneyWorkItem.findMany({
    where: {
      journeyId: journey.id,
      cycleId: input.cycleId,
      role: 'TRIAGER',
      id: { not: item.id },
      status: { notIn: ['COMPLETED', 'SUPERSEDED', 'CANCELLED'] },
    },
    select: { id: true },
  })
  const legacyIds = legacy.map(i => i.id)
  await beforeWrite(tx, input)
  await tx.qualityJourneyWorkAuthorization.updateMany({
    where: { workItemId: { in: legacyIds }, revokedAt: null },
    data: {
      revokedAt: new Date(),
      revokedBy: 'RUNNER',
      revocationReason: 'Replaced by isolated sealed-evidence triage authority.',
    },
  })
  await tx.qualityJourneyWorkAttempt.updateMany({
    where: {
      workItemId: { in: legacyIds },
      status: { notIn: ['COMPLETED', 'CANCELLED', 'REFUSED', 'FAILED', 'EXPIRED'] },
    },
    data: {
      status: 'CANCELLED',
      cancelledAt: new Date(),
      cancelledBy: 'RUNNER',
      cancellationReason: 'Replaced by isolated sealed-evidence triage authority.',
    },
  })
  await tx.qualityJourneyWorkItem.updateMany({
    where: {
      journeyId: journey.id,
      cycleId: input.cycleId,
      role: 'TRIAGER',
      id: { not: item.id },
      status: { notIn: ['COMPLETED', 'SUPERSEDED', 'CANCELLED'] },
    },
    data: { status: 'SUPERSEDED' },
  })
  const assignment = await tx.qualityJourneyTriageAssignment.create({
    data: {
      id: assignmentId,
      journeyId: journey.id,
      executionCycleId: input.executionCycleId,
      workItemId: item.id,
      predecessorReportRevisionId: input.predecessorReport?.reportRevisionId,
      inputHash,
      inputJson: json(input),
    },
  })
  await setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction(journey.id, [item.id], tx, beforeWrite)
  return assignment
}

export async function prepareQualityJourneyTriage(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyTriagePrepareSchema.parse(value)
  await client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, async beforeWrite => {
      await assertCoordinatorMutationSession(coordinatorSession, input, tx)
      const journey = await journeyScope(input, tx)
      if (journey.stage !== 'TRIAGE') throw conflict('Triage is not active.')
      const existing = await tx.qualityJourneyTriageAssignment.findFirst({
        where: { journeyId: input.journeyId, executionCycleId: input.executionCycleId },
        orderBy: { createdAt: 'desc' },
      })
      if (existing) {
        if ((JSON.parse(existing.inputJson) as TriageInput).cycleId !== journey.activeCycleId)
          throw conflict('Triage cycle is stale.')
        return
      }
      await issueTriage(await compileQualityJourneyTriageInput(input, tx), tx, beforeWrite)
    }),
  )
  return getQualityJourneyTriage({ journeyId: input.journeyId, targetProjectId: input.targetProjectId }, client)
}

/** Appraise issues a distinct report identity for each admitted internal attempt. */
export function internalTriageReportRevisionId(journeyId: string, attemptId: string) {
  return idFor('internal-report', journeyId, attemptId)
}

function matchesTriageFields<T extends object>(actual: T, expected: Partial<T>) {
  return (Object.keys(expected) as Array<keyof T>).every(field => actual[field] === expected[field])
}

function assertInternalTriagerScope(journey: QualityJourney, item: QualityJourneyWorkItem) {
  const journeyIsActive = matchesTriageFields(journey, {
    hostingMode: 'APP_SERVER_LOCAL_V1',
    status: 'ACTIVE',
    stage: 'TRIAGE',
  })
  const itemIsCurrent = matchesTriageFields(item, {
    role: 'TRIAGER',
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    cycleId: journey.activeCycleId,
  })
  if (!journeyIsActive || !itemIsCurrent || !JSON.parse(journey.activeWorkItemIdsJson).includes(item.id))
    throw conflict('Internal Triager assignment is stale.')
}

function assertFrozenTriagerLineage(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  assignment: QualityJourneyTriageAssignment,
  frozen: TriageInput,
) {
  if (
    !matchesTriageFields(frozen, {
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: journey.activeCycleId,
      executionCycleId: assignment.executionCycleId,
    })
  )
    throw conflict('Internal Triager frozen assignment lineage is corrupt.')
  if (
    hash(frozen) !== assignment.inputHash ||
    item.inputHash !== assignment.inputHash ||
    json(JSON.parse(item.inputArtifactRefsJson)) !== json(triageInputArtifacts(frozen))
  )
    throw conflict('Internal Triager frozen assignment lineage is corrupt.')
}

type InternalPredecessorReport = Prisma.QualityJourneyTriageReportGetPayload<{
  include: { review: true; assignment: true }
}>

function assertInternalPredecessorReportLineage(
  journey: QualityJourney,
  assignment: QualityJourneyTriageAssignment,
  predecessor: NonNullable<TriageInput['predecessorReport']>,
  prior: InternalPredecessorReport,
) {
  if (
    prior.id !== journey.activeTriageReportId ||
    prior.contentHash !== predecessor.contentHash ||
    prior.assignment.executionCycleId !== assignment.executionCycleId ||
    prior.review?.kind !== 'FULL_REPORT_REVISION' ||
    prior.review.feedback !== predecessor.feedback
  )
    throw conflict('Internal Triager predecessor report lineage is stale.')
  const report = JSON.parse(prior.reportJson)
  if (
    json(report) !== json(predecessor.report) ||
    hash({ report, source: JSON.parse(prior.assignment.inputJson) }) !== prior.contentHash
  )
    throw conflict('Internal Triager predecessor report lineage is stale.')
}

async function restoreInternalTriagePredecessor(
  journey: QualityJourney,
  assignment: QualityJourneyTriageAssignment,
  frozen: TriageInput,
  current: TriageInput,
  tx: Prisma.TransactionClient,
) {
  const predecessor = frozen.predecessorReport
  if (!predecessor) {
    if (assignment.predecessorReportRevisionId) throw conflict('Internal Triager predecessor is missing.')
    return
  }
  const prior = await tx.qualityJourneyTriageReport.findFirst({
    where: { id: predecessor.reportRevisionId, journeyId: journey.id },
    include: { review: true, assignment: true },
  })
  if (!prior) throw conflict('Internal Triager predecessor report lineage is stale.')
  assertInternalPredecessorReportLineage(journey, assignment, predecessor, prior)
  current.predecessorReport = predecessor
}

/** Read-only authority shared by claim, admission, reads and canonical acceptance. */
export async function readInternalTriagerAssignment(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  tx: Prisma.TransactionClient,
) {
  assertInternalTriagerScope(journey, item)
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, item)
  const assignment = await tx.qualityJourneyTriageAssignment.findUnique({ where: { workItemId: item.id } })
  if (!assignment || assignment.journeyId !== journey.id) throw conflict('Specialized Triager assignment is missing.')
  const frozen = JSON.parse(assignment.inputJson) as TriageInput
  assertFrozenTriagerLineage(journey, item, assignment, frozen)
  const current = await compileQualityJourneyTriageInput(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId, executionCycleId: assignment.executionCycleId },
    tx,
  )
  await restoreInternalTriagePredecessor(journey, assignment, frozen, current, tx)
  if (
    assignment.predecessorReportRevisionId !== (frozen.predecessorReport?.reportRevisionId ?? null) ||
    hash(current) !== assignment.inputHash
  )
    throw conflict('Triage accepted input changed after issuance.')
  return { ...frozen, inputHash: assignment.inputHash, scopeHash: hash(JSON.parse(item.authorizationScopeJson)) }
}

async function persistReportArtifact(
  input: TriageInput,
  report: QualityJourneyTriageReport,
  contentHash: string,
  tx: Prisma.TransactionClient,
) {
  const ref = {
    kind: 'TEST_REPORT_ANALYSIS_REVISION' as const,
    artifactId: report.reportRevisionId,
    revisionId: report.reportRevisionId,
    contentHash,
  }
  await tx.qualityJourneyArtifact.create({
    data: {
      id: idFor('artifact', report.reportRevisionId),
      identityKey: `${ref.kind}:${ref.artifactId}:${ref.revisionId}`,
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: input.cycleId,
      ...ref,
      artifactJson: json({ report, source: input }),
    },
  })
  for (const target of triageInputArtifacts(input).filter(r => r.kind !== 'REPORT_REVISION_FEEDBACK')) {
    const relation =
      target.kind === 'EVIDENCE_RECEIPT'
        ? 'ATTRIBUTES'
        : target.kind === 'TEST_REPORT_ANALYSIS_REVISION'
          ? 'SUPERSEDES'
          : 'ANALYZES'
    await tx.qualityJourneyArtifactLink.create({
      data: {
        id: idFor('link', report.reportRevisionId, json(target)),
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        cycleId: input.cycleId,
        relation,
        linkHash: hash({ source: ref, target, relation }),
        sourceJson: json(ref),
        targetJson: json(target),
      },
    })
  }
  return ref
}

type ReportSubmission = ReturnType<typeof qualityJourneyTriageSubmitSchema.parse>
const externalTriageSubmissionSchema = qualityJourneyTriageSubmitSchema
  .omit({ ownerToken: true, idempotencyKey: true })
  .extend(externalQualityJourneyAssignmentFields)
  .strict()

async function activeReportAssignment(
  input: ReportSubmission,
  journey: Awaited<ReturnType<typeof journeyScope>>,
  tx: Prisma.TransactionClient,
) {
  const assignment = await tx.qualityJourneyTriageAssignment.findUnique({ where: { workItemId: input.workItemId } })
  if (!assignment || assignment.journeyId !== journey.id || journey.stage !== 'TRIAGE')
    throw conflict('No active specialized Triager assignment exists.')
  const frozen = JSON.parse(assignment.inputJson) as TriageInput
  assertFrozenReportScope(input, journey, frozen, assignment.inputHash)
  const current = await compileQualityJourneyTriageInput(
    {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      executionCycleId: assignment.executionCycleId,
    },
    tx,
  )
  if (
    hash({ ...current, ...(frozen.predecessorReport ? { predecessorReport: frozen.predecessorReport } : {}) }) !==
    assignment.inputHash
  )
    throw conflict('Triage accepted input changed after issuance.')
  return { assignment, frozen }
}

function assertFrozenReportScope(
  input: ReportSubmission,
  journey: Awaited<ReturnType<typeof journeyScope>>,
  frozen: TriageInput,
  inputHash: string,
) {
  if (
    frozen.cycleId !== journey.activeCycleId ||
    input.report.inputHash !== inputHash ||
    hash(frozen) !== inputHash ||
    !JSON.parse(journey.activeWorkItemIdsJson).includes(input.workItemId)
  )
    throw conflict('Triager input or active cycle is stale.')
}

function assertReportResult(
  input: ReportSubmission,
  output: { kind: string; artifactId: string; revisionId: string; contentHash: string },
) {
  if (
    input.result.attemptId !== input.attemptId ||
    input.result.role !== 'TRIAGER' ||
    input.result.status !== 'COMPLETED' ||
    json(input.result.outputs) !== json([output])
  )
    throw conflict('Triager result must identify exactly the complete report and frozen source hash.')
}

async function assertInternalTriageReportIdentity(
  input: ReportSubmission,
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1') return
  const item = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: input.workItemId } })
  await readInternalTriagerAssignment(journey, item, tx)
  if (input.report.reportRevisionId !== internalTriageReportRevisionId(journey.id, input.attemptId))
    throw conflict('Report must bind the Appraise-issued report revision identity.')
}

async function submitQualityJourneyTriageReportInTransaction(
  input: ReportSubmission,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  admission?: typeof externalTriageAdmission,
) {
  await assertCoordinatorMutationSession(coordinatorSession, input, tx)
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: input.attemptId } })
  if (attempt?.executionMode === 'EXTERNAL_V1' && admission !== externalTriageAdmission)
    throw new ServiceError(
      'EXTERNAL_V1 Triager attempts must use the versioned external submission operation.',
      'UNAUTHORIZED',
    )
  const journey = await journeyScope(input, tx)
  const requestHash = hash(input)
  const replay = await tx.qualityJourneyTriageReport.findUnique({
    where: { journeyId_idempotencyKey: { journeyId: input.journeyId, idempotencyKey: input.idempotencyKey } },
  })
  if (replay) {
    if (replay.requestHash !== requestHash) throw conflict('Report idempotency key was reused with different content.')
    return { reportRevisionId: replay.id, contentHash: replay.contentHash, replayed: true }
  }
  const { assignment, frozen } = await activeReportAssignment(input, journey, tx)
  await assertInternalTriageReportIdentity(input, journey, tx)
  validateQualityJourneyTriageReport(input.report, frozen)
  const contentHash = hash({ report: input.report, source: frozen })
  const output = {
    kind: 'TEST_REPORT_ANALYSIS_REVISION',
    artifactId: input.report.reportRevisionId,
    revisionId: input.report.reportRevisionId,
    contentHash,
  }
  assertReportResult(input, output)
  // Retain the staged E2 terminal gate until integrated verification and exact review.
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
  await beforeWrite(tx, input)
  const ref = await persistReportArtifact(frozen, input.report, contentHash, tx)
  const completion = await completeTriagerWorkWithBusinessJoinInTransaction(
    { ...(typeof coordinatorSession === 'object' ? coordinatorSession : {}), ...input },
    tx,
    beforeWrite,
    queueAttemptTerminal,
  )
  const publication = completion.replayed
    ? undefined
    : {
        kind: 'ROLE_OUTPUT_FINALIZATION' as const,
        terminalAttemptId: input.attemptId,
        terminalResultHash: hash(input.result),
      }
  // Classify this result's report and fixed publication-command business writes.
  // The fixed child classifies the M03 ownership guard before its CAS and disables issuance.
  // A completion replay has no terminal marker.
  const beforeReportFinalization: BeforeJourneyBusinessWrite = (actualTx, actualScope) =>
    beforeWrite(actualTx, actualScope, publication)
  await beforeReportFinalization(tx, input)
  await tx.qualityJourneyTriageReport.create({
    data: {
      id: input.report.reportRevisionId,
      journeyId: journey.id,
      assignmentId: assignment.id,
      contentHash,
      reportJson: json(input.report),
      idempotencyKey: input.idempotencyKey,
      requestHash,
    },
  })
  const after = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journey.id } })
  const command = await publishTriageReportWithBusinessJoinInTransaction(
    {
      commandId: idFor('publish', input.report.reportRevisionId),
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      expectedStateHash: after.stateHash,
      idempotencyKey: `report:${input.idempotencyKey}`,
      report: ref,
    },
    tx,
    beforeReportFinalization,
    coordinatorSession,
  )
  if (command.outcome !== 'COMMITTED') throw conflict('Report publication could not commit.')
  await beforeReportFinalization(tx, input)
  await tx.qualityJourney.update({
    where: { id: journey.id },
    data: { activeTriageReportId: input.report.reportRevisionId },
  })
  return { reportRevisionId: input.report.reportRevisionId, contentHash, replayed: false }
}

export async function submitQualityJourneyTriageReport(
  value: unknown,
  client: Db = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyTriageSubmitSchema.parse(value)
  return withTransaction(client, tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, (beforeWrite, queueAttemptTerminal) =>
      submitQualityJourneyTriageReportInTransaction(input, tx, beforeWrite, queueAttemptTerminal, coordinatorSession),
    ),
  )
}

export async function submitExternalQualityJourneyTriageReport(
  value: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = externalTriageSubmissionSchema.parse(value)
  const { canonical, acceptance } = projectExternalQualityJourneySubmission(
    input,
    { role: 'TRIAGER', operation: 'TRIAGE_REPORT_SUBMIT' },
    principal,
    coordinatorSession,
  )
  return client.$transaction(async tx => {
    const accepted = await acceptExternalQualityJourneySubmissionInTransaction(
      acceptance,
      tx,
      (beforeWrite, queueAttemptTerminal) =>
        submitQualityJourneyTriageReportInTransaction(
          qualityJourneyTriageSubmitSchema.parse(canonical),
          tx,
          beforeWrite,
          queueAttemptTerminal,
          coordinatorSession,
          externalTriageAdmission,
        ),
    )
    return { ...accepted.outcome, replayed: accepted.replayed || accepted.outcome.replayed }
  })
}

type Review = ReturnType<typeof qualityJourneyReportReviewSchema.parse>
async function exactReview(
  input: Review,
  kind: string,
  tx: Prisma.TransactionClient,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  await assertCoordinatorMutationSession(coordinatorSession, input, tx)
  const journey = await journeyScope(input, tx)
  const requestHash = hash({ ...input, kind })
  const replay = await tx.qualityJourneyReportReview.findUnique({
    where: { journeyId_idempotencyKey: { journeyId: input.journeyId, idempotencyKey: input.idempotencyKey } },
  })
  if (replay) {
    if (replay.requestHash !== requestHash) throw conflict('Report review idempotency key conflicts.')
    return { replay }
  }
  const report = await tx.qualityJourneyTriageReport.findFirst({
    where: { id: input.reportRevisionId, journeyId: journey.id },
    include: { assignment: true, review: true },
  })
  if (
    !report ||
    report.review ||
    journey.activeTriageReportId !== report.id ||
    journey.stage !== 'REPORT_REVIEW' ||
    journey.stateHash !== input.expectedStateHash ||
    report.contentHash !== input.expectedReportHash
  )
    throw conflict('Report review must bind the exact current report and state.')
  return { journey, report, requestHash }
}

async function reportReviewCommand(
  input: Review,
  command: 'REQUEST_REPORT_REVISION' | 'START_REMEDIATION_CYCLE',
  payload: unknown,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  coordinatorSession?: CoordinatorSessionCredentials,
  actor: 'USER' | 'RUNNER' = 'USER',
) {
  const result = await submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      command,
      commandId: idFor(command, input.journeyId, input.idempotencyKey),
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      actor,
      expectedStateHash: input.expectedStateHash,
      idempotencyKey: `report-review:${input.idempotencyKey}`,
      inputArtifactRefs: [
        {
          kind: 'TEST_REPORT_ANALYSIS_REVISION',
          artifactId: input.reportRevisionId,
          revisionId: input.reportRevisionId,
          contentHash: input.expectedReportHash,
        },
      ],
      payload,
    },
    tx,
    beforeWrite,
    true,
    false,
    coordinatorSession,
  )
  if (result.outcome !== 'COMMITTED') throw conflict('Report review transition could not commit.')
}

/** Trusted local UI entry point. A feedback request always reviews the full report. */
export async function requestQualityJourneyReportRevision(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyReportReviewSchema.parse(value)
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, async beforeWrite => {
      const context = await exactReview(input, 'FULL_REPORT_REVISION', tx, coordinatorSession)
      if (context.replay) return context.replay
      const { report, requestHash } = context
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      await beforeWrite(tx, input)
      const receipt = await tx.qualityJourneyReportReview.create({
        data: {
          id: idFor('review', input.journeyId, input.idempotencyKey),
          journeyId: input.journeyId,
          reportRevisionId: report.id,
          kind: 'FULL_REPORT_REVISION',
          feedback: input.feedback,
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
      })
      await reportReviewCommand(
        input,
        'REQUEST_REPORT_REVISION',
        { reviewedRevisionId: report.id, reviewedHash: report.contentHash, feedback: input.feedback },
        tx,
        beforeWrite,
        coordinatorSession,
      )
      const source = JSON.parse(report.assignment.inputJson) as TriageInput
      await tx.qualityJourneyArtifact.create({
        data: {
          id: idFor('feedback', report.id),
          identityKey: `REPORT_REVISION_FEEDBACK:${report.id}:unrevisioned`,
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          cycleId: source.cycleId,
          kind: 'REPORT_REVISION_FEEDBACK',
          artifactId: report.id,
          contentHash: hash(input.feedback),
          artifactJson: json(input.feedback),
        },
      })
      await issueTriage(
        {
          ...source,
          predecessorReport: {
            reportRevisionId: report.id,
            contentHash: report.contentHash,
            report: JSON.parse(report.reportJson),
            feedback: input.feedback,
          },
        },
        tx,
        beforeWrite,
      )
      return receipt
    }),
  )
}

/** UI approval atomically consumes this report's explicit correction proposal. */
export async function approveQualityJourneyRemediation(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyReportReviewSchema.parse(value)
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, async beforeWrite => {
      const context = await exactReview(input, 'AUTOMATION_CORRECTION_APPROVED', tx, coordinatorSession)
      if (context.replay) return context.replay
      const content = qualityJourneyTriageReportSchema.parse(JSON.parse(context.report.reportJson))
      if (!content.remediation) throw conflict('The reviewed report has no bounded automation correction proposal.')
      return issueRemediation(
        input,
        context,
        content.remediation,
        'AUTOMATION_CORRECTION_APPROVED',
        tx,
        beforeWrite,
        coordinatorSession,
      )
    }),
  )
}

type Remediation = NonNullable<QualityJourneyTriageReport['remediation']> & {
  verifiedExploreRepair?: ReturnType<typeof exploreTimingRepairProofSchema.parse>
}

async function issueRemediation(
  input: Review,
  context: Exclude<Awaited<ReturnType<typeof exactReview>>, { replay: unknown }>,
  remediation: Remediation,
  kind: 'AUTOMATION_CORRECTION_APPROVED' | typeof verifiedAutomationCorrection,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const { journey, report, requestHash } = context
  const cycleId = idFor('cycle', input.journeyId, report.id)
  const scope = {
    reportRevisionId: report.id,
    reportHash: report.contentHash,
    sourceExecutionCycleId: report.assignment.executionCycleId,
    ...remediation,
  }
  const latest = await tx.qualityJourneyCycle.findFirst({
    where: { journeyId: journey.id },
    orderBy: { sequence: 'desc' },
  })
  await beforeWrite(tx, input)
  await tx.qualityJourneyCycle.create({
    data: {
      id: cycleId,
      journeyId: journey.id,
      sequence: (latest?.sequence ?? 0) + 1,
      predecessorCycleId: journey.activeCycleId,
      scopeJson: json({ remediation: scope, scopeHash: hash(scope) }),
    },
  })
  const receipt = await tx.qualityJourneyReportReview.create({
    data: {
      id: idFor('review', input.journeyId, input.idempotencyKey),
      journeyId: journey.id,
      reportRevisionId: report.id,
      kind,
      feedback: input.feedback,
      successorCycleId: cycleId,
      idempotencyKey: input.idempotencyKey,
      requestHash,
    },
  })
  await tx.qualityJourneyArtifact.create({
    data: {
      id: idFor('remediation', report.id),
      identityKey: `REMEDIATION_APPROVAL:remediation:${report.id}:unrevisioned`,
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId,
      kind: 'REMEDIATION_APPROVAL',
      artifactId: `remediation:${report.id}`,
      contentHash: hash(scope),
      artifactJson: json(scope),
    },
  })
  await reportReviewCommand(
    input,
    'START_REMEDIATION_CYCLE',
    {
      reportRevisionId: report.id,
      remediationScope: kind === verifiedAutomationCorrection ? json({ scopeHash: hash(scope) }) : json(scope),
      cycleId,
    },
    tx,
    beforeWrite,
    coordinatorSession,
    kind === verifiedAutomationCorrection ? 'RUNNER' : 'USER',
  )
  await ensureQualityJourneyAutomationForApprovedScenarios(input, tx, beforeWrite)
  return receipt
}

type ExploreRepairInput = { journeyId: string; targetProjectId: string; expectedStateHash: string }
type ExploreRepairCandidate = NonNullable<Awaited<ReturnType<typeof readExploreTimingRepairCandidate>>>

async function observeExploreRepair(candidate: ExploreRepairCandidate, client: PrismaClient, targetProjectId: string) {
  if (!(await verifyExploreTimingRunReports(candidate, client, targetProjectId))) return null
  const observation = await collectExplorePreparationEvidence(candidate.profile, true)
  if (observation.status !== 'VERIFIED') return observation
  const catalog = exploreCatalogIdentity(observation.evidence)
  if (candidate.checks.some(check => check.catalogIdentity !== catalog)) return { status: 'INVENTORY_CHANGED' as const }
  return observation
}

function matchesExploreRepairCandidate(current: ExploreRepairCandidate, original: ExploreRepairCandidate) {
  return (
    current.report.id === original.report.id &&
    current.report.contentHash === original.report.contentHash &&
    current.profile.source?.href === original.profile.source?.href &&
    json(current.checks) === json(original.checks)
  )
}

async function recordUnverifiedExploreRepair(
  tx: Prisma.TransactionClient,
  current: { id: string; targetProjectId: string; stateHash: string },
  reportRevisionId: string,
  reason: string,
) {
  const { _max } = await tx.qualityJourneyEvent.aggregate({
    where: { journeyId: current.id },
    _max: { sequence: true },
  })
  await tx.qualityJourneyEvent.create({
    data: {
      id: exploreRepairProbeEventId(reportRevisionId),
      journeyId: current.id,
      targetProjectId: current.targetProjectId,
      sequence: (_max.sequence ?? 0) + 1,
      eventType: 'EXPLORE_TIMING_REPAIR_UNVERIFIED',
      predecessorStateHash: current.stateHash,
      successorStateHash: current.stateHash,
      payloadJson: json({ reportRevisionId, reason }),
    },
  })
}

export async function startAppManagedExploreTimingRepair(input: ExploreRepairInput, client: PrismaClient) {
  return withAppManagedWorker(input, client, async worker => {
    const journey = await journeyScope(input, client)
    if (journey.stateHash !== input.expectedStateHash || !journey.currentCoordinatorSessionId) return false
    const session = await client.qualityJourneyCoordinatorSession.findUnique({
      where: { id: journey.currentCoordinatorSessionId },
    })
    const principal = `appraise-local:${input.targetProjectId}`
    if (session?.status !== 'ACTIVE' || session.ownerPrincipalId !== principal || session.generation === null)
      return false
    const owner: CoordinatorSessionBinding = {
      ...input,
      coordinatorSessionId: session.id,
      coordinatorGeneration: session.generation,
      coordinatorPrincipalId: principal,
    }
    const candidate = await readExploreTimingRepairCandidate(journey, client)
    if (!candidate) return false
    const outcome = await observeExploreRepair(candidate, client, input.targetProjectId)
    return client.$transaction(tx =>
      withJourneyBusinessWriteJoinInTransaction(tx, input, owner, async beforeWrite => {
        await worker.assertSetup(tx)
        await assertCoordinatorMutationSession(owner, input, tx)
        const current = await journeyScope(input, tx)
        const stable = await readExploreTimingRepairCandidate(current, tx)
        if (
          !stable ||
          current.stateHash !== input.expectedStateHash ||
          !matchesExploreRepairCandidate(stable, candidate)
        )
          return false

        if (outcome?.status !== 'VERIFIED') {
          await beforeWrite(tx, input)
          await recordUnverifiedExploreRepair(
            tx,
            current,
            candidate.report.id,
            outcome?.status ?? 'SEALED_REPORT_NOT_MATCHED',
          )
          return false
        }

        const review = qualityJourneyReportReviewSchema.parse({
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          expectedStateHash: input.expectedStateHash,
          reportRevisionId: candidate.report.id,
          expectedReportHash: candidate.report.contentHash,
          idempotencyKey: `verified-explore-timing:${candidate.report.id}`,
          feedback:
            'Appraise reproduced the loading race and verified the missing article controls after the page finished loading.',
        })
        const context = await exactReview(review, verifiedAutomationCorrection, tx, owner)
        if (context.replay) return false
        const report = qualityJourneyTriageReportSchema.parse(JSON.parse(context.report.reportJson))
        const proof = exploreTimingRepairProofSchema.parse({
          evidence: outcome.evidence,
          receipts: stable.checks.map(check => check.receipt),
        })
        await issueRemediation(
          review,
          context,
          verifiedExploreRemediation(report.findings, proof),
          verifiedAutomationCorrection,
          tx,
          beforeWrite,
          owner,
        )
        return true
      }),
    )
  })
}

registerInternalTriagerReadiness(readInternalTriagerAssignment)
