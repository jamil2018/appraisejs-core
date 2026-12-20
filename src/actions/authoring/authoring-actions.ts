'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { listAuthoringModules } from '@/services/authoring/authoring-browser'
import { saveScenarioDraftSchema } from '@/lib/authoring-scenario-draft'
import { persistScenarioDraft } from '@/services/authoring/scenario-draft-service'
import { ServiceError } from '@/services/shared/errors'

export async function getAuthoringNavigation(projectId: string) {
  const parsed = z.string().trim().min(1).max(256).safeParse(projectId)
  if (!parsed.success || parsed.data !== projectId) throw new ServiceError('Select a valid project.', 'VALIDATION', 400)
  const project = await requireActiveProjectForMutation(parsed.data)
  return listAuthoringModules(project.id)
}

export async function saveScenarioDraft(value: unknown) {
  const input = saveScenarioDraftSchema.safeParse(value)
  if (!input.success) return { error: input.error.issues[0]?.message ?? 'Check the scenario details.' }
  try {
    await requireActiveProjectForMutation(input.data.projectId)
    const draft = await persistScenarioDraft(input.data)
    revalidatePath('/authoring')
    return draft
  } catch (error) {
    return {
      error:
        error instanceof ServiceError
          ? error.message
          : 'Could not save this scenario draft. Retry the save from this form.',
    }
  }
}
