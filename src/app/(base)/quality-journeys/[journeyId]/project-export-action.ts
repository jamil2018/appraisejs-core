'use server'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { exportRequest, projectExport } from '@/services/coordinator/project-export'
export async function reviewProjectExport(input: unknown) {
  try {
    const parsed = exportRequest.parse(input)
    await requireActiveProjectForMutation(parsed.selection.targetProjectId)
    return await projectExport(parsed)
  } catch {
    return { kind: 'error' as const }
  }
}
