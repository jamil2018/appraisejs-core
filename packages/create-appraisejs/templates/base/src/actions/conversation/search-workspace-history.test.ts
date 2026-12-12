import { beforeEach, describe, expect, it, vi } from 'vitest'

import { parseHistorySearch, workspaceHistoryHref } from '@/lib/conversation/workspace-history'
import { searchWorkspaceHistory } from './search-workspace-history'

const mocks = vi.hoisted(() => ({ scope: vi.fn(), list: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.scope }))
vi.mock('@/services/conversation/workspace-history', () => ({
  listWorkspaceHistory: mocks.list,
  workspaceHistoryPageSize: 30,
}))

describe('project history search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.scope.mockResolvedValue({ id: 'one', displayName: 'Project one' })
  })

  it('rejects foreign scopes and invalid searches before accessing titles', async () => {
    const search = parseHistorySearch({})
    expect(await searchWorkspaceHistory('two', search)).toBeNull()
    expect(await searchWorkspaceHistory('one', { ...search, page: 1.5 })).toBeNull()
    expect(await searchWorkspaceHistory('one', { ...search, query: 'x'.repeat(121) })).toBeNull()
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.scope).toHaveBeenCalledWith()
  })

  it('preserves only scoped bookmark fields and queries the requested draft page', async () => {
    const search = parseHistorySearch({ history: 'journeys', q: '  A & B  ', page: '2' })
    expect(workspaceHistoryHref('one', search)).toBe('/conversations/new?history=journeys&q=A+%26+B&page=2&project=one')
    mocks.list.mockResolvedValue({ items: [], hasMore: false })
    expect(await searchWorkspaceHistory('one', search)).toEqual({
      projectName: 'Project one',
      items: [],
      hasMore: false,
    })
    expect(mocks.list).toHaveBeenCalledWith('one', 'A & B', 2, undefined, 'journeys')
    expect(parseHistorySearch({ history: 'constructor', page: '1e200' })).toEqual({ filter: 'all', query: '', page: 1 })
  })
})
