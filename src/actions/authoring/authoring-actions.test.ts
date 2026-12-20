import { it, expect, vi } from 'vitest'
import { getAuthoringNavigation } from './authoring-actions'
const scope = vi.hoisted(() => vi.fn())
const list = vi.hoisted(() => vi.fn())
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: scope }))
vi.mock('@/services/authoring/authoring-browser', () => ({ listAuthoringModules: list }))
vi.mock('@/services/authoring/scenario-draft-service', () => ({ persistScenarioDraft: vi.fn() }))
it('rejects invalid navigation without raw parser details and preserves the scoped list contract', async () => {
  for (const id of ['', '  ', 'a'.repeat(257)])
    await expect(getAuthoringNavigation(id)).rejects.toMatchObject({
      message: 'Select a valid project.',
      statusCode: 400,
    })
  expect(scope).not.toHaveBeenCalled()
  scope.mockRejectedValueOnce(new Error('Project changed'))
  await expect(getAuthoringNavigation('previous')).rejects.toThrow('Project changed')
  expect(list).not.toHaveBeenCalled()
  scope.mockResolvedValueOnce({ id: 'active' })
  list.mockResolvedValueOnce([{ id: 'qa' }])
  expect(await getAuthoringNavigation('active')).toEqual([{ id: 'qa' }])
  expect(list).toHaveBeenCalledWith('active')
})
