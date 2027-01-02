'use server'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { suggestRegressions } from '@/services/coordinator/regression-designer'
import { ServiceError } from '@/services/shared/errors'

export async function regressionProposalsAction(input: {
  journeyId: string
  projectId: string
  expectedStateHash: string
}) {
  const { journeyId, projectId, expectedStateHash } = z
    .object({
      journeyId: z.string().min(1).max(200),
      projectId: z.string().min(1).max(200),
      expectedStateHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    })
    .strict()
    .parse(input)
  const { id } = await requireActiveProjectForMutation()
  if (id !== projectId) return { error: 'Reload the active project.' } as const
  try {
    return { data: await suggestRegressions(prisma, { journeyId, targetProjectId: id, expectedStateHash }) } as const
  } catch (error) {
    if (error instanceof z.ZodError)
      return { error: 'The designer returned an invalid suggestion. Try again.' } as const
    return {
      error:
        error instanceof ServiceError ? error.message : 'The designer could not finish these suggestions. Try again.',
    } as const
  }
}
