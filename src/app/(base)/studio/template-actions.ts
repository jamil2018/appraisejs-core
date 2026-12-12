'use server'

import { revalidatePath } from 'next/cache'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { saveJourneyTemplate } from '@/services/coordinator/journey-template-service'

export async function saveJourneyTemplateAction(projectId: string, value: unknown) {
  try {
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId)
      return { ok: false as const, error: 'Choose the active project before editing templates.' }
    await saveJourneyTemplate(project.id, value)
    revalidatePath('/studio')
    return { ok: true as const }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Could not save the template.' }
  }
}
