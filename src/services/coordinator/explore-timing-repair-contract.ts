import { z } from 'zod'

import type { QualityJourneyTriageReport } from '@/lib/quality-journey'

import { explorePreparationEvidenceSchema } from './explore-preparation-evidence'

export const verifiedAutomationCorrection = 'AUTOMATION_CORRECTION_VERIFIED'
const exploreTimingRepairScope =
  'Wait for the verified Explore content to load before checking article identity, search results and inventory.'
export const exploreTimingRepairProofSchema = z
  .object({
    evidence: explorePreparationEvidenceSchema.extend({ loadingRaceVerified: z.literal(true) }),
    receipts: z
      .array(
        z
          .object({ id: z.string(), hash: z.string().regex(/^sha256:[a-f0-9]{64}$/), scenarioRevisionId: z.string() })
          .strict(),
      )
      .length(2),
  })
  .strict()

export function verifiedExploreRemediation(
  findings: QualityJourneyTriageReport['findings'],
  proof: z.infer<typeof exploreTimingRepairProofSchema>,
) {
  return {
    kind: 'AUTOMATION_CORRECTION' as const,
    findingIds: findings.map(finding => finding.findingId).sort(),
    scenarioRevisionIds: proof.receipts.map(receipt => receipt.scenarioRevisionId).sort(),
    scope: exploreTimingRepairScope,
    verifiedExploreRepair: proof,
  }
}
