import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createModuleAction, updateModuleAction } from './module-actions'

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), scope: vi.fn(), revalidate: vi.fn() }))
vi.mock('@/services/module/module-service', () => ({ createModule: mocks.create, updateModule: mocks.update }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.scope }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

describe('createModuleAction', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.scope.mockResolvedValue({ id: 'project' })
    mocks.create.mockResolvedValue({ id: 'child' })
  })

  it('creates in the resolved project and refreshes both lists', async () => {
    const input = { name: ' Child ', parentId: 'parent', projectId: 'other' }
    expect(await createModuleAction('project', input)).toMatchObject({ success: true, data: { id: 'child' } })
    expect(mocks.scope).toHaveBeenCalledWith('project')
    expect(mocks.create).toHaveBeenCalledWith({ name: 'Child', parentId: 'parent' }, 'project')
    expect(mocks.revalidate.mock.calls).toEqual([['/modules'], ['/authoring']])
  })

  it.each([
    ['', 'Child', 'parent'],
    ['project', '  ', 'parent'],
    ['project', 'Child', ''],
  ])('rejects incomplete input %s %s %s', async (projectId, name, parentId) => {
    expect(await createModuleAction(projectId, { name, parentId })).toMatchObject({ success: false })
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })
})

it('scopes edits and forwards the original version before refreshing both views', async () => {
  vi.resetAllMocks()
  mocks.scope.mockResolvedValue({ id: 'project' })
  const version = new Date(0).toISOString()
  const result = await updateModuleAction('project', { name: ' Child ', parentId: 'parent' }, 'child', version)
  expect(result.success).toBe(true)
  expect(mocks.scope).toHaveBeenCalledWith('project')
  expect(mocks.update).toHaveBeenCalledWith('child', { name: 'Child', parentId: 'parent' }, 'project', version)
  expect(mocks.revalidate.mock.calls).toEqual([['/authoring'], ['/modules']])
})
