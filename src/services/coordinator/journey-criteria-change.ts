import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { clearDesignForCriteriaChange } from './journey-design-service'
import { requestApprovedCriteriaChange, requestReviewedCriteriaChange } from './quality-journey-service'

/** Sends approved criteria back for review and returns the Journey state that the analyzer continues from. */
export async function changeApprovedCriteria(
  input: {
    journeyId: string
    targetProjectId: string
    expectedStateHash: string
    version: number
    feedback: string
  },
  client: PrismaClient = prisma,
) {
  const { journeyId, targetProjectId, expectedStateHash, version, feedback } = input
  const scope = { journeyId, targetProjectId }
  return client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirst({
      where: { id: journeyId, targetProjectId },
      select: { stage: true },
    })
    if (journey?.stage === 'SCENARIO_REVIEW')
      return requestReviewedCriteriaChange(tx, scope, expectedStateHash, version, feedback)
    await clearDesignForCriteriaChange(scope, version, tx)
    return requestApprovedCriteriaChange(tx, scope, expectedStateHash, feedback)
  })
}
