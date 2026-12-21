import { beforeEach, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({ project: vi.fn(), list: vi.fn(), revalidate: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/locator/locator-service', () => ({ listLocators: mocks.list }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

import { getAllLocatorsAction } from './locator-actions'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-a' })
  mocks.list.mockResolvedValue([{ id: 'locator-a' }])
})

it('scopes the locator list and preserves resolver and service error status', async () => {
  await expect(getAllLocatorsAction()).resolves.toMatchObject({
    status: 200,
    success: true,
    data: [{ id: 'locator-a' }],
  })
  expect(mocks.list).toHaveBeenCalledWith('project-a')
  mocks.project.mockRejectedValueOnce(new ServiceError('Unknown project', 'VALIDATION', 400))
  await expect(getAllLocatorsAction()).resolves.toMatchObject({ status: 400, success: false, error: 'Unknown project' })
  mocks.list.mockRejectedValueOnce(new ServiceError('Stale project', 'CONFLICT', 409))
  await expect(getAllLocatorsAction()).resolves.toMatchObject({ status: 409, success: false, error: 'Stale project' })
  expect(mocks.list).toHaveBeenCalledTimes(2)
  expect(mocks.revalidate).not.toHaveBeenCalled()
})
