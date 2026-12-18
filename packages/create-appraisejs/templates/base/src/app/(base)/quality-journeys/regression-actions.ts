'use server'

import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyRequirementSchema } from '@/lib/quality-journey/requirement-values'
import type { RegressionPlan } from '@/lib/quality-journey/regression-scope'
import { journeyRegressions } from '@/services/reconciliation/journey-regressions'

const request = z
  .object({
    projectId: z.string().min(1).max(200),
    brief: qualityJourneyRequirementSchema.pick({ objective: true, includedScope: true, excludedScope: true }),
  })
  .strict()
export async function reviewJourneyRegressions(input: unknown): Promise<RegressionPlan | null> {
  try {
    const { projectId, brief } = request.parse(input)
    const project = await requireActiveProjectForMutation(projectId)
    if (project.id !== projectId) return null
    return await journeyRegressions(project.id, brief)
  } catch {
    return null
  }
}
