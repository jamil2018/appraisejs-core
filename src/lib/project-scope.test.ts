import { describe, expect, it } from 'vitest'

import {
  isProjectScopedPath,
  projectSelectionReturnTo,
  shouldRequireProjectSelection,
  staleProjectScopeReturnTo,
  withProjectScope,
} from './project-scope'

describe('project scope route gate', () => {
  it('recognizes scoped collection and detail routes', () => {
    expect(isProjectScopedPath('/')).toBe(true)
    expect(isProjectScopedPath('/quality-journeys/journey-1')).toBe(true)
    expect(isProjectScopedPath('/knowledge/requirements/revision-1')).toBe(true)
    expect(isProjectScopedPath('/test-suites/create')).toBe(true)
    expect(isProjectScopedPath('/projects')).toBe(false)
    expect(isProjectScopedPath('/settings')).toBe(false)
    expect(isProjectScopedPath('/settings/project')).toBe(true)
    expect(isProjectScopedPath('/settings/appearance')).toBe(false)
    expect(isProjectScopedPath('/environments')).toBe(true)
    expect(isProjectScopedPath('/collaboration/ai-providers')).toBe(false)
    expect(isProjectScopedPath('/settings/ai-providers')).toBe(false)
    expect(isProjectScopedPath('/settings/agent-setup')).toBe(true)
    expect(isProjectScopedPath('/collaboration/repository')).toBe(true)
    expect(isProjectScopedPath('/collaboration/changes')).toBe(true)
    expect(isProjectScopedPath('/collaboration/github')).toBe(true)
  })

  it('requires selection only when both URL and cookie scope are absent', () => {
    expect(shouldRequireProjectSelection({ pathname: '/quality-journeys' })).toBe(true)
    expect(shouldRequireProjectSelection({ pathname: '/collaboration' })).toBe(false)
    expect(shouldRequireProjectSelection({ pathname: '/settings/ai-providers' })).toBe(false)
    expect(shouldRequireProjectSelection({ pathname: '/collaboration/changes' })).toBe(true)
    expect(shouldRequireProjectSelection({ pathname: '/quality-journeys', urlProjectId: 'project-1' })).toBe(false)
    expect(shouldRequireProjectSelection({ pathname: '/quality-journeys', cookieProjectId: 'project-1' })).toBe(false)
  })

  it('adds the selected project while preserving the requested destination', () => {
    expect(withProjectScope('/quality-journeys/journey-1?review=triage', 'project 1')).toBe(
      '/quality-journeys/journey-1?review=triage&project=project+1',
    )
    expect(withProjectScope('https://example.com', 'project-1')).toBe('/?project=project-1')
    expect(projectSelectionReturnTo('/reports?view=failed')).toBe('/reports?view=failed')
    expect(projectSelectionReturnTo('/collaboration')).toBe('/collaboration')
    expect(projectSelectionReturnTo('https://example.test/reports')).toBe('/')
    expect(projectSelectionReturnTo('/api/internal/project-scope/clear')).toBe('/')
    expect(projectSelectionReturnTo(['/reports', '/test-cases'])).toBe('/')
  })
})

describe('stale project scope cleanup', () => {
  const registeredProjectIds = new Set(['project-1'])

  it('removes a deleted project while preserving unrelated query parameters', () => {
    expect(
      staleProjectScopeReturnTo({
        requestTarget: '/reports?project=deleted&view=failed',
        registeredProjectIds,
      }),
    ).toBe('/reports?view=failed')
  })

  it('clears an invalid cookie without changing a valid project URL', () => {
    expect(
      staleProjectScopeReturnTo({
        requestTarget: '/reports?project=project-1',
        registeredProjectIds,
        cookieProjectId: 'deleted',
      }),
    ).toBe('/reports?project=project-1')
  })

  it('leaves valid URL and cookie scope unchanged', () => {
    expect(
      staleProjectScopeReturnTo({
        requestTarget: '/reports?project=project-1',
        registeredProjectIds,
        cookieProjectId: 'project-1',
      }),
    ).toBeNull()
  })
})
