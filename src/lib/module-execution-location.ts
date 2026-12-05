import { withProjectScope } from '@/lib/project-scope'

export function moduleExecutionHref(
  path: string,
  projectId: string,
  moduleId?: string,
  options: { filter?: string; cursor?: string; q?: string } = {},
) {
  const query = new URLSearchParams()
  if (moduleId) query.set('module', moduleId)
  if (options.filter === 'recentFailed') query.set('filter', options.filter)
  if (options.q) query.set('q', options.q)
  if (options.cursor) query.set('cursor', options.cursor)
  return withProjectScope(path + (query.size ? '?' + query : ''), projectId)
}
