'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { listAuthoringModules } from '@/services/authoring/authoring-browser'
import { publishManualScenarioDraftSchema, saveScenarioDraftSchema } from '@/lib/authoring-scenario-draft'
import { persistScenarioDraft, publishManualScenarioDraft } from '@/services/authoring/scenario-draft-service'
import { ServiceError } from '@/services/shared/errors'

export async function getAuthoringNavigation(projectId: string) {
  const project = await requireActiveProjectForMutation(z.string().min(1).max(256).parse(projectId))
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

export async function publishReviewedScenarioDraft(value: unknown) {
  const input = publishManualScenarioDraftSchema.safeParse(value)
  if (!input.success) return { error: 'Refresh the saved scenario review before publishing.' }
  try {
    await requireActiveProjectForMutation(input.data.projectId)
    const published = await publishManualScenarioDraft(input.data)
    revalidatePath('/authoring')
    revalidatePath('/test-cases')
    return published
  } catch (error) {
    return {
      error:
        error instanceof ServiceError
          ? error.message
          : 'Could not confirm publication. Refresh the review before trying again.',
    }
  }
}
