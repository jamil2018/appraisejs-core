'use server'
import { revalidatePath } from 'next/cache'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { savePersonalDefaults, saveProjectDefaults } from '@/services/workspace-defaults/workspace-defaults-service'

export async function updatePersonalDefaults(input: unknown) {
  try {
    await savePersonalDefaults(input)
    revalidatePath('/', 'layout')
    return { success: true as const }
  } catch {
    return { success: false as const, error: 'Could not save preferences. Review the selected values and try again.' }
  }
}

export async function updateProjectDefaults(projectId: string, input: unknown) {
  try {
    const project = await requireActiveProjectForMutation(projectId)
    if (project.id !== projectId)
      return { success: false as const, error: 'Select this project before saving its defaults.' }
    await saveProjectDefaults(projectId, input)
    revalidatePath('/', 'layout')
    return { success: true as const }
  } catch {
    return {
      success: false as const,
      error: 'Could not save project defaults. Check that environments still belong to this project.',
    }
  }
}
