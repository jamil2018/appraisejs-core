import { z } from 'zod'

import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { discoveryTargetUrlSchema } from '@/lib/quality-journey/discovery-target-url'

const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/)

export function analysisApprovalReceiptText(revision: number) {
  return `Test approach revision ${revision} approved.`
}

export const chatAnalysisReviewSchema = z
  .object({
    journeyId: qualityJourneyIdentifierSchema,
    revisionId: qualityJourneyIdentifierSchema,
    reviewHash: hash,
    stateHash: hash,
    discoveryTargetUrl: discoveryTargetUrlSchema.optional(),
  })
  .strict()

export type ChatAnalysisReview = z.infer<typeof chatAnalysisReviewSchema>

export const chatAnalysisQuestionSchema = z
  .object({
    journeyId: qualityJourneyIdentifierSchema,
    revisionId: qualityJourneyIdentifierSchema,
    questionId: qualityJourneyIdentifierSchema,
    stateHash: hash,
  })
  .strict()

export type ChatAnalysisQuestion = z.infer<typeof chatAnalysisQuestionSchema>
