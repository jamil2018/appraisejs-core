import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { ServiceError } from '@/services/shared/errors'

const order = z
  .object({
    projectId: qualityJourneyIdentifierSchema,
    conversationId: z.guid(),
    messageId: z.string().min(1).max(200),
    reviewHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

type Message = { targetProjectId: string; conversationId: string; messageId: string }

/** Save and Run have separate server actions. Both require a project-scoped message and an exact user review. */
export async function applyChatTestReview(
  input: unknown,
  apply: (message: Message, reviewHash: string) => Promise<unknown>,
  paths: readonly string[],
  fallback: string,
) {
  const parsed = order.safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Reload this chat and try again.' }
  const { projectId, reviewHash, ...message } = parsed.data
  try {
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('This chat belongs to a different project.', 'CONFLICT')
    await apply({ targetProjectId: project.id, ...message }, reviewHash)
    revalidatePath(`/conversations/${message.conversationId}`)
    for (const path of paths) revalidatePath(path)
    return { success: true as const }
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof ServiceError ? error.message : fallback,
    }
  }
}
