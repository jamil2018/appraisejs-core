import { z } from 'zod'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import type { ConversationRecord } from './workspace-records'

export const rerunApprovalText = 'Allow and rerun'

/** The saved rerun review a typed permission answers. */
export const rerunReviewSchema = z
  .object({
    messageId: z.guid(),
    testRunId: qualityJourneyIdentifierSchema,
    scenarioRevisionId: qualityJourneyIdentifierSchema.optional(),
    reviewHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict()
export type RerunReview = z.infer<typeof rerunReviewSchema>

/** Only the words on the button give permission. A general “looks good” or “yes” never does. */
export function isRerunApprovalRequest(content: string) {
  return /^allow and rerun(?: (?:it|this check|this test))?[.!]?$/i.test(content.trim())
}

/** The review at the end of the chat, which is the one the person is looking at. */
export function latestRerunReview(
  messages: ReadonlyArray<{ id: string; role: string; records: ConversationRecord[] }>,
): RerunReview | undefined {
  const last = messages.at(-1)
  const reviews = last?.role === 'APPRAISE' ? last.records.filter(record => record.historicalRerun) : []
  const [record] = reviews
  if (!last || reviews.length !== 1 || !record?.historicalRerun) return undefined
  const { reviewHash, scenarioRevisionId } = record.historicalRerun
  return rerunReviewSchema.safeParse({
    messageId: last.id,
    testRunId: record.id,
    reviewHash,
    ...(scenarioRevisionId && { scenarioRevisionId }),
  }).data
}
