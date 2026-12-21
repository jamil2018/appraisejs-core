import { expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'
import { environmentSchema } from '@/constants/form-opts/environment-form-opts'

const { active, list, remove, revalidate } = vi.hoisted(() => ({
  active: vi.fn(async () => ({ id: 'active' })),
  list: vi.fn(async () => [{ id: 'environment-a' }]),
  remove: vi.fn(async () => undefined),
  revalidate: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: active }))
vi.mock('@/services/environment/environment-service', () => ({ listEnvironments: list, deleteEnvironments: remove }))
vi.mock('next/cache', () => ({ revalidatePath: revalidate }))

import {
  createEnvironmentAction,
  deleteEnvironmentAction,
  getAllEnvironmentsAction,
  updateEnvironmentAction,
} from './environment-actions'

it('returns scoped environments and preserves bounded resolver errors', async () => {
  vi.clearAllMocks()
  await expect(getAllEnvironmentsAction('active')).resolves.toMatchObject({
    status: 200,
    success: true,
    data: [{ id: 'environment-a' }],
  })
  expect(active).toHaveBeenCalledWith('active')
  expect(list).toHaveBeenCalledWith('active')

  active.mockRejectedValueOnce(new ServiceError('Select an active project.', 'VALIDATION', 400))
  await expect(getAllEnvironmentsAction()).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Select an active project.',
  })
  active.mockRejectedValueOnce(new ServiceError('Project scope changed.', 'CONFLICT', 409))
  await expect(getAllEnvironmentsAction('foreign')).resolves.toEqual({
    status: 409,
    success: false,
    error: 'Project scope changed.',
  })
  expect(list).toHaveBeenCalledTimes(1)
})

it('deletes only after scoped resolution and maps refusals without revalidation', async () => {
  vi.clearAllMocks()
  active.mockRejectedValueOnce(new ServiceError('Select an active project.', 'VALIDATION', 400))
  await expect(deleteEnvironmentAction(['environment-a'])).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Select an active project.',
  })
  expect(remove).not.toHaveBeenCalled()
  expect(revalidate).not.toHaveBeenCalled()

  remove.mockRejectedValueOnce(new ServiceError('Selection changed.', 'CONFLICT', 409))
  await expect(deleteEnvironmentAction(['environment-a'])).resolves.toEqual({
    status: 409,
    success: false,
    error: 'Selection changed.',
  })
  expect(revalidate).not.toHaveBeenCalled()

  await expect(deleteEnvironmentAction(['environment-a'])).resolves.toMatchObject({ status: 200, success: true })
  expect(remove).toHaveBeenLastCalledWith(['environment-a'], 'active')
  expect(revalidate).toHaveBeenCalledExactlyOnceWith('/environments')
})

it('returns generic 400 for malformed create and update inputs before resolution', async () => {
  vi.clearAllMocks()
  const malformed = { name: 'Invalid', baseUrl: 'bad url' }
  await expect(createEnvironmentAction(null, malformed)).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Invalid environment input.',
  })
  await expect(updateEnvironmentAction(null, malformed, 'environment-a')).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Invalid environment input.',
  })
  expect(active).not.toHaveBeenCalled()
  expect(revalidate).not.toHaveBeenCalled()
})

it('rejects whitespace-only names on create and edit through the shared form schema', async () => {
  vi.clearAllMocks()
  const invalid = { name: '   ', baseUrl: 'http://127.0.0.1:1' }
  expect(environmentSchema.safeParse(invalid).success).toBe(false)
  expect(environmentSchema.safeParse({ ...invalid, name: '  Local  ' }).success).toBe(true)
  await expect(createEnvironmentAction(null, invalid)).resolves.toMatchObject({ status: 400, success: false })
  await expect(updateEnvironmentAction(null, invalid, 'environment-a')).resolves.toMatchObject({
    status: 400,
    success: false,
  })
  expect(active).not.toHaveBeenCalled()
})
