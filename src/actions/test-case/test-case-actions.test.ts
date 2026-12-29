import { expect, it, vi } from 'vitest'
import { getTestCaseByIdAction } from './test-case-actions'

const findFirst = vi.hoisted(() => vi.fn())
vi.mock('@/config/db-config', () => ({ default: { testCase: { findFirst } } }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: 'active' }) }))

it.each(['missing', 'foreign'])('returns the same scoped 404 for a %s test scenario', async id => {
  findFirst.mockResolvedValueOnce(null)
  await expect(getTestCaseByIdAction(id)).resolves.toEqual({
    success: false,
    status: 404,
    error: 'Test scenario not found',
  })
  expect(findFirst).toHaveBeenLastCalledWith(
    expect.objectContaining({ where: { id, targetProjectId: 'active', archivedAt: null } }),
  )
})
