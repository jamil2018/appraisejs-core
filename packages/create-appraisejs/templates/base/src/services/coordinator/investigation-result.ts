import { z } from 'zod'
import type { JourneyInvestigation } from '@prisma/client'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey/execution-contracts'

const assessmentBody = z
  .object({
    observations: z
      .array(
        z
          .object({
            probe: z.enum(['exact', 'word', 'phrase', 'absent', 'suggestion']),
            outcome: z.enum(['found', 'empty', 'unknown']),
          })
          .strict(),
      )
      .length(5)
      .refine(rows => new Set(rows.map(r => r.probe)).size === 5),
    investigator: z.string().min(1).max(2400),
    triager: z.string().min(1).max(2400),
    verdict: z.enum(['TARGET_DEFECT', 'VALIDATION_DEFECT', 'INCONCLUSIVE']),
    provider: z.string().min(1),
    model: z.string().min(1),
  })
  .strict()

const earlier = z
  .object({ attemptId: z.string(), completedAt: z.string(), resultHash: z.string(), result: assessmentBody })
  .strict()
const assessment = assessmentBody.extend({ prior: z.array(earlier).max(2).optional() })
export function previousAssessments(row: JourneyInvestigation | null, binding: Binding) {
  if (!row?.resultJson) return []
  if (row.status !== 'complete') return z.array(earlier).max(2).parse(JSON.parse(row.resultJson))
  const saved = readAssessment(row, binding)
  if (!saved || !row.completedAt || !row.resultHash) throw new Error('Invalid prior investigation')
  const { prior = [], ...result } = saved
  return [
    ...prior,
    { attemptId: row.attemptId, completedAt: row.completedAt.toISOString(), resultHash: row.resultHash, result },
  ]
}
export function groundedAssessment(input: unknown) {
  const result = assessment.parse(input)
  const outcomes = Object.fromEntries(result.observations.map(o => [o.probe, o.outcome]))
  // A successful recheck alone cannot prove the original test was defective.
  if (
    result.verdict !== 'INCONCLUSIVE' &&
    !(
      result.verdict === 'TARGET_DEFECT' &&
      outcomes.exact === 'empty' &&
      outcomes.word === 'found' &&
      outcomes.absent === 'empty'
    )
  ) {
    result.verdict = 'INCONCLUSIVE'
    result.triager = 'The controls did not establish a reproducible product defect or isolate a test error.'
  }
  return result
}
type Binding = Pick<JourneyInvestigation, 'reportId' | 'reportHash' | 'scenarioId' | 'targetProjectId' | 'journeyId'>
export function investigationHash(
  { reportId, reportHash, scenarioId, targetProjectId, journeyId, attemptId }: Binding & { attemptId: string },
  result: ReturnType<typeof groundedAssessment>,
) {
  return hash({ reportId, reportHash, scenarioId, targetProjectId, journeyId, attemptId, result })
}
export function readAssessment(row: JourneyInvestigation | null | undefined, binding: Binding) {
  if (
    !row ||
    row.status !== 'complete' ||
    !row.resultJson ||
    !row.completedAt ||
    Object.entries(binding).some(([k, v]) => row[k as keyof Binding] !== v)
  )
    return
  try {
    const result = groundedAssessment(JSON.parse(row.resultJson))
    if (investigationHash(row, result) === row.resultHash) return result
  } catch {
    return
  }
}
