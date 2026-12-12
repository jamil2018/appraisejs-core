'use server'

import { z } from 'zod'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { historyFilters, workspaceHistoryQueryLimit, type HistorySearch } from '@/lib/conversation/workspace-history'
import { listWorkspaceHistory, workspaceHistoryPageSize } from '@/services/conversation/workspace-history'

const searchSchema = z.object({
  filter: z.enum(historyFilters),
  query: z.string().max(workspaceHistoryQueryLimit),
  page: z
    .number()
    .int()
    .positive()
    .max(Math.floor(Number.MAX_SAFE_INTEGER / workspaceHistoryPageSize)),
})

export async function searchWorkspaceHistory(projectId: string, search: HistorySearch) {
  // Resolve the actual action URL/cookie independently. Never use the caller's ID as a fallback.
  const project = await requireActiveProjectForMutation()
  const parsed = searchSchema.safeParse(search)
  if (project.id !== projectId || !parsed.success) return null
  const { query, page, filter } = parsed.data
  return {
    projectName: project.displayName,
    ...(await listWorkspaceHistory(project.id, query, page, undefined, filter)),
  }
}
