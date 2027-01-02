import type { JourneyInvestigationAttempt } from '@prisma/client'
import { z } from 'zod'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey/execution-contracts'
import {
  behaviorSchema,
  investigationLimits,
  experimentSchema,
  observationSchema,
  verdictSchema,
} from './investigation-tools'

const schema = z
  .object({
    investigator: z.string().min(1).max(2400),
    triager: z.string().min(1).max(2400),
    model: z.string().min(1),
    provider: z.string().min(1),
    verdict: verdictSchema,
    behaviors: z.array(behaviorSchema).max(12).optional(),
    stopReason: z.enum(['characterized', 'scope', 'exhausted', 'budget', 'stalled']).optional(),
    rounds: z.number().int().positive().max(investigationLimits.batches).optional(),
    experiments: z.array(experimentSchema).max(investigationLimits.maximum),
    observations: z.array(observationSchema).max(investigationLimits.maximum),
    citations: z.array(z.number().int()).max(investigationLimits.maximum + 1),
    learning: z.string().max(300),
    contextHash: z.string(),
    hasFailure: z.boolean().optional(),
    memoryCount: z.number().int().min(0).max(8),
  })
  .strict()
  .refine(r => r.experiments.length === r.observations.length)
export type AdaptiveResult = z.infer<typeof schema>
export function assessEvidence(input: unknown) {
  const result = schema.parse(input)
  // Findings have their own evidence, independent of the verdict on the approved check.
  const seen = new Set<string>()
  if (result.behaviors)
    result.behaviors = result.behaviors.filter(finding => {
      const key = finding.statement.toLowerCase()
      if (seen.has(key) || new Set(finding.citations).size !== finding.citations.length) return false
      if (!finding.citations.every(n => ['observed', 'absent'].includes(result.observations[n - 1]?.outcome)))
        return false
      seen.add(key)
      return true
    })
  const cited = [...new Set(result.citations)].map(n =>
    n === 0 && result.hasFailure ? { outcome: 'sealed' } : result.observations[n - 1],
  )
  if (
    !cited.some(o => o?.outcome === 'sealed') ||
    !cited.some(o => o?.outcome === 'observed' || o?.outcome === 'absent') ||
    cited.some(o => !o || o.outcome === 'unknown' || o.outcome === 'blocked')
  ) {
    const downgrade = result.verdict !== 'INCONCLUSIVE'
    result.verdict = 'INCONCLUSIVE'
    result.learning = ''
    result.citations = []
    if (downgrade) result.triager = 'The investigation could not verify the assessment with the available observations.'
  }
  return result
}
type Binding = Pick<
  JourneyInvestigationAttempt,
  'reportId' | 'reportHash' | 'journeyId' | 'targetProjectId' | 'scenarioId'
>
export function assessmentHash(
  { reportId, reportHash, journeyId, targetProjectId, scenarioId, attemptId }: Binding & { attemptId: string },
  result: AdaptiveResult,
) {
  return hash({ reportId, reportHash, journeyId, targetProjectId, scenarioId, attemptId, result })
}
export function readAdaptive(row: JourneyInvestigationAttempt | undefined, binding: Binding) {
  if (
    !row ||
    row.status !== 'complete' ||
    !row.completedAt ||
    !row.resultJson ||
    Object.entries(binding).some(([key, value]) => row[key as keyof Binding] !== value)
  )
    return
  try {
    const result = schema.parse(JSON.parse(row.resultJson))
    if (assessmentHash(row, result) === row.resultHash) return assessEvidence(result)
  } catch {
    return
  }
}
