export type AuthoringLocation = {
  module?: string
  suite?: string
  view?: 'suites' | 'locators'
  q?: string
  outcome?: 'PASSED' | 'FAILED' | 'not-run'
  page?: number
  preview?: string
  create?: 'scenario'
}

export function authoringHref(projectId: string, selection: AuthoringLocation = {}) {
  const params = new URLSearchParams({ project: projectId })
  for (const [key, value] of Object.entries(selection)) {
    if (value) params.set(key, String(value))
  }
  return '/authoring?' + params
}

export function authoringReturnTo(value: unknown, projectId: string) {
  if (typeof value !== 'string' || !value.startsWith('/authoring?') || value.length > 2048) return undefined
  const url = new URL(value, 'http://appraise.local')
  if (
    url.pathname !== '/authoring' ||
    url.searchParams.getAll('project').length !== 1 ||
    url.searchParams.get('project') !== projectId
  )
    return undefined
  return url.pathname + url.search + url.hash
}

export function withAuthoringReturn(href: string, back: string) {
  const url = new URL(href, 'http://appraise.local')
  url.searchParams.set('back', back)
  return url.pathname + url.search + url.hash
}

export function scenarioDraftHref(
  projectId: string,
  draftId: string,
  suiteId?: string,
  moduleId?: string,
  fromScenario?: string,
) {
  const params = new URLSearchParams({ project: projectId })
  if (suiteId) params.set('suite', suiteId)
  if (moduleId) params.set('module', moduleId)
  if (fromScenario) params.set('fromScenario', fromScenario)
  return '/authoring/drafts/' + encodeURIComponent(draftId) + '?' + params
}
