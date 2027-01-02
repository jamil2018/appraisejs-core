// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { selectTargetProjectAction } from '@/actions/target-project/target-project-actions'
import { recentProjectIds, resumePath, useProjectResume, useSectionHref } from './project-resume'

vi.mock('@/actions/target-project/target-project-actions', () => ({
  selectTargetProjectAction: vi.fn(async () => ({ success: true })),
}))

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage']) {
    const data = new Map<string, string>()
    vi.stubGlobal(name, {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    })
  }
  vi.clearAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('remembers the last project from a direct link and scopes each section to its own project', () => {
  const hook = renderHook(
    ({ id, path }) => {
      useProjectResume(id, 'a', path)
      return useSectionHref(id, '/conversations/new')
    },
    { initialProps: { id: 'a', path: '/conversations/saved' } },
  )
  expect(selectTargetProjectAction).not.toHaveBeenCalled()
  hook.rerender({ id: 'a', path: '/reports/one' })
  expect(hook.result.current).toBe('/conversations/saved?project=a')
  hook.rerender({ id: 'b', path: '/actions/drafts/two' })
  expect(hook.result.current).toBe('/conversations/new?project=b')
  expect(selectTargetProjectAction).toHaveBeenCalledWith({ targetProjectId: 'b' })
  expect(recentProjectIds()).toEqual(['b', 'a'])
  expect(resumePath('a', '/dashboard')).toBe('/reports/one')
  expect(resumePath('b', '/dashboard')).toBe('/dashboard')
  expect(resumePath('b', '/actions')).toBe('/actions/drafts/two')
})

it('ignores external, wrong-section and stale query destinations', () => {
  for (const unsafe of ['//example.org', '/conversations/a', '/reports?project=b', '/projects']) {
    window.sessionStorage.setItem('appraise.location.a.workspace', unsafe)
    expect(resumePath('a', '/dashboard')).toBe('/dashboard')
  }
})
