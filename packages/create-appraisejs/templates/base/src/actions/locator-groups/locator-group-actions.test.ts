import { beforeEach, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  list: vi.fn(),
  unique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/locator-group/locator-group-service', () => ({
  listLocatorGroups: mocks.list,
  checkLocatorGroupNameUnique: mocks.unique,
  createLocatorGroup: mocks.create,
  updateLocatorGroup: mocks.update,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

import {
  checkLocatorGroupNameUniqueAction,
  createLocatorGroupAction,
  getAllLocatorGroupsAction,
  updateLocatorGroupAction,
} from './locator-group-actions'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-a' })
  mocks.list.mockResolvedValue([{ id: 'group-a' }])
  mocks.unique.mockResolvedValue(true)
  mocks.create.mockResolvedValue({ id: 'group-a' })
  mocks.update.mockResolvedValue({ id: 'group-a' })
})

it('rejects malformed group names and missing routes before create or update writes', async () => {
  const valid = { name: '  Checkout  ', moduleId: 'module-a', route: '/checkout' }
  for (const value of [
    { ...valid, name: '   ' },
    { ...valid, name: 42 },
    { ...valid, route: undefined },
    { ...valid, route: '   ' },
  ]) {
    await expect(createLocatorGroupAction(null, value as never)).resolves.toMatchObject({ status: 400, success: false })
    await expect(updateLocatorGroupAction(null, value as never, 'group-a')).resolves.toMatchObject({
      status: 400,
      success: false,
    })
  }
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.revalidate).not.toHaveBeenCalled()
  await expect(createLocatorGroupAction(null, valid)).resolves.toMatchObject({ status: 200, success: true })
  expect(mocks.create).toHaveBeenCalledWith({ name: 'Checkout', moduleId: 'module-a', route: '/checkout' }, 'project-a')
})

it('scopes the group list and preserves resolver and service error status', async () => {
  await expect(getAllLocatorGroupsAction()).resolves.toMatchObject({
    status: 200,
    success: true,
    data: [{ id: 'group-a' }],
  })
  expect(mocks.list).toHaveBeenCalledWith('project-a')
  mocks.project.mockRejectedValueOnce(new ServiceError('Unknown project', 'VALIDATION', 400))
  await expect(getAllLocatorGroupsAction()).resolves.toMatchObject({
    status: 400,
    success: false,
    error: 'Unknown project',
  })
  mocks.list.mockRejectedValueOnce(new ServiceError('Stale project', 'CONFLICT', 409))
  await expect(getAllLocatorGroupsAction()).resolves.toMatchObject({
    status: 409,
    success: false,
    error: 'Stale project',
  })
  expect(mocks.list).toHaveBeenCalledTimes(2)
  expect(mocks.revalidate).not.toHaveBeenCalled()
})

it('scopes uniqueness and preserves resolver and service error status', async () => {
  await expect(checkLocatorGroupNameUniqueAction('Free', 'group-a')).resolves.toMatchObject({
    status: 200,
    success: true,
    data: { isUnique: true },
  })
  expect(mocks.unique).toHaveBeenCalledWith('Free', 'project-a', 'group-a')
  mocks.project.mockRejectedValueOnce(new ServiceError('Unknown project', 'VALIDATION', 400))
  await expect(checkLocatorGroupNameUniqueAction('Free')).resolves.toMatchObject({
    status: 400,
    success: false,
    error: 'Unknown project',
  })
  mocks.unique.mockRejectedValueOnce(new ServiceError('Stale project', 'CONFLICT', 409))
  await expect(checkLocatorGroupNameUniqueAction('Free')).resolves.toMatchObject({
    status: 409,
    success: false,
    error: 'Stale project',
  })
  expect(mocks.unique).toHaveBeenCalledTimes(2)
  expect(mocks.revalidate).not.toHaveBeenCalled()
})
