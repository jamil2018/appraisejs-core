import { withProjectScope } from '@/lib/project-scope'

export const workspaceHistoryLabel = 'Search chats and Journeys'
export const workspaceHistoryQueryLimit = 120
export const workspaceHistoryPageSize = 30
export const historyFilters = ['all', 'chats', 'journeys', 'drafts', 'archived'] as const
export type HistoryFilter = (typeof historyFilters)[number]
export type HistorySearch = { filter: HistoryFilter; query: string; page: number }
export type HistoryParams = { history?: string; q?: string; page?: string }

export function parseHistorySearch(params: HistoryParams): HistorySearch {
  const page = Number(params.page)
  return {
    filter: historyFilters.find(value => value === params.history) ?? 'all',
    query: typeof params.q === 'string' ? params.q.trim().slice(0, workspaceHistoryQueryLimit) : '',
    page:
      typeof params.page === 'string' &&
      Number.isSafeInteger(page * workspaceHistoryPageSize) &&
      Number.isInteger(page) &&
      page > 0
        ? page
        : 1,
  }
}

export function workspaceHistoryHref(projectId?: string, search = parseHistorySearch({})) {
  const params = new URLSearchParams({ history: search.filter })
  if (search.query) params.set('q', search.query)
  if (search.page > 1) params.set('page', String(search.page))
  const path = '/conversations/new?' + params
  return projectId ? withProjectScope(path, projectId) : path
}
