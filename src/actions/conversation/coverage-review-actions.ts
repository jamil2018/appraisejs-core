'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { decideCoverage } from '@/services/reconciliation/coverage-review'

const schema = z
  .object({
    projectId: z.string().min(1).max(128),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['ARCHIVE', 'KEEP', 'SUPERSEDE']),
  })
  .strict()

export async function decideCoverageReview(input: unknown): Promise<{ success: boolean; error?: string }> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { success: false, error: 'Open the latest coverage review.' }
  try {
    const project = await requireActiveProjectForMutation()
    if (project.id !== parsed.data.projectId)
      return { success: false, error: 'Return to the original project to review these tests.' }
    await decideCoverage(parsed.data)
    for (const path of ['/test-cases', '/test-suites', '/conversations', '/quality-journeys', '/test-runs'])
      revalidatePath(path, 'layout')
    return { success: true }
  } catch {
    return {
      success: false,
      error: 'This comparison changed or a test is protected. Refresh the review before trying again.',
    }
  }
}
