'use server'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { readProjectMemory } from '@/services/project-memory/read'
import type { MemoryResult } from '@/services/project-memory/types'
import {
  chatGptConnection,
  isChatGptConnectionSupported,
} from '@/services/provider-connection/chatgpt-connection-service'

export async function readProjectMemoryAction(projectId: string): Promise<MemoryResult | { error: string }> {
  const unavailable = { error: 'Project memory unavailable. Reopen the active project and try again.' }
  if (process.env.APPRAISE_PROJECT_MEMORY_PILOT !== '1') return unavailable
  try {
    // Bind to the current page and active project, never accept the client argument as authority.
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) return unavailable
    const account = isChatGptConnectionSupported() ? await chatGptConnection.readLookupProfile() : undefined
    const result = await readProjectMemory({ projectId, accountKey: account?.key })
    if (account && (await chatGptConnection.readLookupProfile())?.key !== account.key) return unavailable
    return result
  } catch {
    return unavailable
  }
}
