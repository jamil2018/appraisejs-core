'use server'
import { revalidatePath } from 'next/cache'
import { headers } from 'next/headers'
import { requireActiveProject } from '@/lib/active-project'
import { APPRAISE_REQUEST_TARGET_HEADER } from '@/lib/project-scope'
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
    // Use the project defaults page’s explicit selection before falling back to the
    // active cookie. The form's ID can detect a tab switch but must never establish scope.
    const target = (await headers()).get(APPRAISE_REQUEST_TARGET_HEADER)
    const url = new URL(target ?? '/', 'http://appraise.local')
    const selection = url.pathname === '/settings/project' ? url.searchParams.getAll('project') : []
    const project = await requireActiveProject(selection.length === 1 ? selection[0] : undefined)
    if (project.id !== projectId)
      return { success: false as const, error: 'Select this project before saving its defaults.' }
    await saveProjectDefaults(project.id, input)
    revalidatePath('/', 'layout')
    return { success: true as const }
  } catch {
    return {
      success: false as const,
      error: 'Could not save project defaults. Check the selected project, environments and preferences.',
    }
  }
}
