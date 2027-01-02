export const AI_PROVIDERS_PATH = '/settings/ai-providers'

export const ACTIVE_PROJECT_COOKIE = 'appraise-active-project'
export const APPRAISE_PATHNAME_HEADER = 'x-appraise-pathname'
export const APPRAISE_REQUEST_TARGET_HEADER = 'x-appraise-request-target'

const PROJECT_SCOPED_ROUTE_SEGMENTS = new Set([
  'actions',
  'authoring',
  'dashboard',
  'environments',
  'knowledge',
  'locator-groups',
  'locators',
  'modules',
  'collaboration',
  'conversations',
  'quality-journeys',
  'reports',
  'tags',
  'step-definitions',
  'studio',
  'template-test-cases',
  'test-cases',
  'test-runs',
  'test-suites',
])

export function isProjectScopedPath(pathname: string) {
  if (pathname === AI_PROVIDERS_PATH || pathname === '/collaboration/ai-providers') return false
  if (pathname === '/') return true
  if (['/settings/agent-setup', '/settings/environments', '/settings/project'].includes(pathname)) return true
  const [segment] = pathname.split('/').filter(Boolean)
  return Boolean(segment && PROJECT_SCOPED_ROUTE_SEGMENTS.has(segment))
}

export function shouldRequireProjectSelection(input: {
  pathname: string
  urlProjectId?: string | null
  cookieProjectId?: string | null
}) {
  return (
    input.pathname !== '/collaboration' &&
    isProjectScopedPath(input.pathname) &&
    !input.urlProjectId &&
    !input.cookieProjectId
  )
}

export function projectSelectionReturnTo(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/'
  const base = 'http://appraise.local'
  try {
    const target = new URL(value, base)
    if (target.origin !== base) return '/'
    if (target.pathname !== '/collaboration' && !isProjectScopedPath(target.pathname)) return '/'
    return target.pathname + target.search
  } catch {
    return '/'
  }
}

export function withProjectScope(returnTo: string, projectId: string) {
  const safeReturnTo = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'
  const [pathname, query = ''] = safeReturnTo.split('?', 2)
  const searchParams = new URLSearchParams(query)
  searchParams.set('project', projectId)
  return `${pathname}?${searchParams.toString()}`
}

export function staleProjectScopeReturnTo(input: {
  requestTarget: string
  registeredProjectIds: ReadonlySet<string>
  cookieProjectId?: string | null
}) {
  const requestTarget = new URL(input.requestTarget, 'http://appraise.local')
  const urlProjectId = requestTarget.searchParams.get('project')
  const invalidUrlProject = Boolean(urlProjectId && !input.registeredProjectIds.has(urlProjectId))
  const invalidCookieProject = Boolean(input.cookieProjectId && !input.registeredProjectIds.has(input.cookieProjectId))
  if (!invalidUrlProject && !invalidCookieProject) return null

  if (invalidUrlProject) requestTarget.searchParams.delete('project')
  return `${requestTarget.pathname}${requestTarget.search}`
}
