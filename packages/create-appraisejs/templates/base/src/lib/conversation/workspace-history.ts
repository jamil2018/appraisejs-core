import { withProjectScope } from '@/lib/project-scope'

export const workspaceHistoryLabel = 'Search chats and Journeys'
export const workspaceHistoryQueryLimit = 120

export function workspaceHistoryHref(projectId?: string, query = '', page = 1) {
  const params = new URLSearchParams()
  if (query.trim()) params.set('q', query.trim().slice(0, workspaceHistoryQueryLimit))
  if (page > 1) params.set('page', String(page))
  const path = '/conversations/search' + (params.size ? '?' + params : '')
  return projectId ? withProjectScope(path, projectId) : path
}
