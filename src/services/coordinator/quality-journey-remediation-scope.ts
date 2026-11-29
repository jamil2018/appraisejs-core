import type { Prisma, PrismaClient } from '@prisma/client'
import { hashQualityJourneyExecutionValue as hash, qualityJourneyTriageReportSchema } from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import {
  exploreTimingRepairProofSchema,
  verifiedAutomationCorrection,
  verifiedExploreRemediation,
} from './explore-timing-repair-contract'

type Db = PrismaClient | Prisma.TransactionClient
type RepairProof = ReturnType<typeof exploreTimingRepairProofSchema.parse>
type TriageReport = ReturnType<typeof qualityJourneyTriageReportSchema.parse>

async function assertRepairReceipts(
  db: Db,
  executionCycleId: string,
  receipts: RepairProof['receipts'],
  findings: TriageReport['findings'],
) {
  const receiptCount = await db.qualityJourneyExecutionEvidenceReceipt.count({
    where: {
      executionCycleId,
      OR: receipts.map(receipt => ({ id: receipt.id, receiptHash: receipt.hash })),
    },
  })
  if (
    receiptCount !== receipts.length ||
    receipts.some(
      receipt =>
        !findings.some(
          finding =>
            finding.evidenceReceiptId === receipt.id && finding.scenarioRevisionId === receipt.scenarioRevisionId,
        ),
    )
  )
    throw new ServiceError('Verified correction evidence is stale or broadened.', 'CONFLICT')
}

async function assertRepairArtifact(db: Db, journeyId: string, cycleId: string, reportId: string, scopeHash: string) {
  const bound = await db.qualityJourneyArtifact.findFirst({
    where: { journeyId, cycleId, kind: 'REMEDIATION_APPROVAL', artifactId: `remediation:${reportId}` },
    select: { contentHash: true, artifactJson: true },
  })
  if (!bound || bound.contentHash !== scopeHash || hash(JSON.parse(bound.artifactJson)) !== bound.contentHash)
    throw new ServiceError('Verified correction lost its immutable authority artifact.', 'CONFLICT')
}

/** A cycle's scenario subset needs an exact immutable Appraise-owned report decision. */
export async function qualityJourneyRemediationScope(journeyId: string, cycleId: string, db: Db) {
  const cycle = await db.qualityJourneyCycle.findFirst({ where: { id: cycleId, journeyId } })
  if (!cycle) throw new ServiceError('Journey cycle is unavailable.', 'CONFLICT')
  const scope = JSON.parse(cycle.scopeJson)
  if (!scope.remediation) return null
  const approval = await db.qualityJourneyReportReview.findFirst({
    where: {
      journeyId,
      successorCycleId: cycleId,
      kind: { in: ['AUTOMATION_CORRECTION_APPROVED', verifiedAutomationCorrection] },
    },
    include: { report: { include: { assignment: true } } },
  })
  if (!approval || approval.report.journeyId !== journeyId)
    throw new ServiceError('Remediation requires a persisted exact report decision.', 'UNAUTHORIZED')
  const report = qualityJourneyTriageReportSchema.parse(JSON.parse(approval.report.reportJson))
  const proof =
    approval.kind === verifiedAutomationCorrection
      ? exploreTimingRepairProofSchema.parse(scope.remediation.verifiedExploreRepair)
      : undefined
  const remediation = proof ? verifiedExploreRemediation(report.findings, proof) : report.remediation
  if (!remediation) throw new ServiceError('Remediation requires an exact correction scope.', 'UNAUTHORIZED')
  if (proof)
    await assertRepairReceipts(db, approval.report.assignment.executionCycleId, proof.receipts, report.findings)
  const expected = {
    reportRevisionId: approval.report.id,
    reportHash: approval.report.contentHash,
    sourceExecutionCycleId: approval.report.assignment.executionCycleId,
    ...remediation,
    verifiedExploreRepair: proof,
  }
  if (hash(scope.remediation) !== hash(expected) || scope.scopeHash !== hash(expected))
    throw new ServiceError('Remediation cycle scope is stale or broadened.', 'CONFLICT')
  if (proof) await assertRepairArtifact(db, journeyId, cycleId, approval.report.id, scope.scopeHash)
  return expected
}
