import { beforeEach, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/test-suite/test-suite-service', () => ({
  listTestSuites: mocks.list,
  deleteTestSuitesByIds: mocks.remove,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

import {
  createTestSuiteAction,
  deleteTestSuiteAction,
  getAllTestSuitesAction,
  updateTestSuiteAction,
} from './test-suite-actions'
import { testSuiteSchema } from '@/constants/form-opts/test-suite-form-opts'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-1' })
  mocks.list.mockResolvedValue([{ id: 'suite-1' }])
  mocks.remove.mockResolvedValue(undefined)
})

it('scopes reads and preserves the prior generic error envelope', async () => {
  await expect(getAllTestSuitesAction()).resolves.toMatchObject({
    status: 200,
    success: true,
    data: [{ id: 'suite-1' }],
  })
  expect(mocks.list).toHaveBeenCalledWith('project-1')
  mocks.list.mockRejectedValue(new ServiceError('foreign', 'CONFLICT', 409))
  await expect(getAllTestSuitesAction()).resolves.toMatchObject({ success: false })
})

it('invalidates the suite list only after a successful scoped deletion', async () => {
  await expect(deleteTestSuiteAction(['suite-1'])).resolves.toMatchObject({ status: 200, success: true })
  expect(mocks.remove).toHaveBeenCalledWith(['suite-1'], 'project-1', true)
  expect(mocks.revalidate).toHaveBeenCalledWith('/test-suites')
  mocks.remove.mockRejectedValue(new ServiceError('blocked', 'CONFLICT', 409))
  await expect(deleteTestSuiteAction(['suite-1'])).resolves.toMatchObject({
    status: 409,
    success: false,
    error: 'blocked',
  })
  expect(mocks.revalidate).toHaveBeenCalledTimes(1)
})

it('rejects names shorter than three characters after trimming on create and edit', async () => {
  const invalid = { name: '   ', moduleId: 'module-1' }
  expect(testSuiteSchema.safeParse(invalid).success).toBe(false)
  expect(testSuiteSchema.safeParse({ ...invalid, name: '  ab  ' }).success).toBe(false)
  expect(testSuiteSchema.safeParse({ ...invalid, name: '  abc  ' }).success).toBe(true)
  await expect(createTestSuiteAction(null, invalid)).resolves.toMatchObject({ status: 400, success: false })
  await expect(updateTestSuiteAction(null, invalid, 'suite-1')).resolves.toMatchObject({ status: 400, success: false })
  expect(mocks.project).not.toHaveBeenCalled()
})
