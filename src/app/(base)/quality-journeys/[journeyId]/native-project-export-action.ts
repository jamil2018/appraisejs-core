'use server'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { nativeProjectExport, nativeProjectExportRequest } from '@/services/engine-native/native-project-export'

export async function reviewNativeProjectExport(input: unknown) {
  try {
    const request = nativeProjectExportRequest.parse(input)
    await requireActiveProjectForMutation(request.selection.targetProjectId)
    return await nativeProjectExport(request)
  } catch {
    return { kind: 'error' as const }
  }
}
