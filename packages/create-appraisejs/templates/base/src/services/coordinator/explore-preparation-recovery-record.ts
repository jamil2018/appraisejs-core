import type { Prisma, QualityJourneyWorkAttempt, QualityJourneyWorkItem } from '@prisma/client'
import { z } from 'zod'
import { utcTimestamp } from '@/lib/wire-timestamp'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { operatorLocatorRequirementId } from '@/lib/quality-journey/automation-contracts'
import {
  explorePreparationEvidenceSchema,
  explorePreparationOperations,
  exploreWaitOperation,
  type ExplorePreparationEvidence,
} from './explore-preparation-evidence'

const verified = z.object({
  status: z.literal('VERIFIED'),
  evidence: explorePreparationEvidenceSchema,
})
const outcome = z.discriminatedUnion('status', [
  verified,
  z.object({ status: z.literal('INVENTORY_UNVERIFIED') }),
  z.object({ status: z.literal('EVIDENCE_UNAVAILABLE') }),
])
export const exploreRecoveryRecord = z.object({
  workItemId: z.string(),
  predecessorAttemptId: z.string(),
  successorAttempt: z.number().int().positive(),
  inputHash: z.string(),
  failureHash: z.string(),
  dispatchReservedAt: utcTimestamp,
  dispatchStartedAt: utcTimestamp,
  outcome,
})
export const exploreRecoveryEventId = (attemptId: string) => `qje_explore_preparation_${attemptId}`
export const exploreRecoveryEventType = 'EXPLORE_PREPARATION_EVIDENCE_COLLECTED'

export async function readExploreRecoveryRecord(
  item: Pick<QualityJourneyWorkItem, 'id' | 'journeyId' | 'targetProjectId' | 'inputHash'>,
  predecessor: Pick<QualityJourneyWorkAttempt, 'id' | 'workItemId' | 'attempt' | 'failureJson' | 'status'>,
  tx: Prisma.TransactionClient,
) {
  if (predecessor.workItemId !== item.id || predecessor.status !== 'FAILED' || !predecessor.failureJson) return null
  const event = await tx.qualityJourneyEvent.findUnique({ where: { id: exploreRecoveryEventId(predecessor.id) } })
  if (
    event?.eventType !== exploreRecoveryEventType ||
    event.journeyId !== item.journeyId ||
    event.targetProjectId !== item.targetProjectId
  )
    return null
  const record = exploreRecoveryRecord.parse(JSON.parse(event.payloadJson))
  if (
    record.workItemId !== item.id ||
    record.predecessorAttemptId !== predecessor.id ||
    record.successorAttempt !== predecessor.attempt + 1 ||
    record.inputHash !== item.inputHash ||
    record.failureHash !== hashCanonical(JSON.parse(predecessor.failureJson))
  )
    return null
  return record
}

export async function readExploreSuccessorEvidence(
  attempt: Pick<QualityJourneyWorkAttempt, 'workItemId' | 'attempt' | 'replacesAttemptId'>,
  tx: Prisma.TransactionClient,
) {
  if (!attempt.replacesAttemptId) {
    const item = await tx.qualityJourneyWorkItem.findUnique({ where: { id: attempt.workItemId } })
    if (!item || item.role !== 'AUTOMATOR') return null
    const { qualityJourneyRemediationScope } = await import('./quality-journey-remediation-scope')
    return (
      (await qualityJourneyRemediationScope(item.journeyId, item.cycleId, tx))?.verifiedExploreRepair?.evidence ?? null
    )
  }
  const predecessor = await tx.qualityJourneyWorkAttempt.findUnique({
    where: { id: attempt.replacesAttemptId },
    include: { workItem: true },
  })
  if (!predecessor || predecessor.workItemId !== attempt.workItemId || predecessor.attempt + 1 !== attempt.attempt)
    return null
  const record = await readExploreRecoveryRecord(predecessor.workItem, predecessor, tx)
  return record?.outcome.status === 'VERIFIED' ? record.outcome.evidence : null
}

export function exploreOperationInputs(
  operation:
    | ReturnType<typeof explorePreparationOperations>['search'][number][number]
    | ReturnType<typeof explorePreparationOperations>['inventory'][number][number],
  scenarioRevisionId: string,
  evidence: ExplorePreparationEvidence,
) {
  const parameters = [
    ...('url' in operation ? [{ name: 'url', type: 'string', value: operation.url }] : []),
    ...('state' in operation ? [{ name: 'state', type: 'string', value: operation.state }] : []),
    ...('value' in operation ? [{ name: 'value', type: 'string', value: operation.value }] : []),
    ...('values' in operation ? [{ name: 'expectedTexts', type: 'json', value: operation.values }] : []),
  ]
  const reviewedSelector =
    'css' in operation && operation.css
      ? {
          selector: 'css=' + operation.css,
          reason: 'Verified against the approved Explore deployment during preparation.',
          evidenceHash: hashCanonical(evidence),
        }
      : null
  return {
    parameters,
    locatorRequirements: reviewedSelector
      ? [
          {
            requirementId: operatorLocatorRequirementId(scenarioRevisionId, reviewedSelector),
            parameterName: operation.operation === exploreWaitOperation ? 'elementName' : 'target',
            runtimeParameter: true,
            reviewedSelector,
          },
        ]
      : [],
    testData: [],
  }
}
