import { expect, it, vi } from 'vitest'
import {
  createTestCaseAction,
  getAllTestCasesAction,
  getTestCaseByIdAction,
  updateTestCaseAction,
} from './test-case-actions'
import { ServiceError } from '@/services/shared/errors'
import { testCaseSchema } from '@/constants/form-opts/test-case-form-opts'

const findFirst = vi.hoisted(() => vi.fn())
const active = vi.hoisted(() => vi.fn(async () => ({ id: 'active' })))
vi.mock('@/config/db-config', () => ({ default: { testCase: { findFirst } } }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: active }))

it.each(['missing', 'foreign'])('returns the same scoped 404 for a %s test case', async id => {
  findFirst.mockResolvedValueOnce(null)
  await expect(getTestCaseByIdAction(id)).resolves.toEqual({
    success: false,
    status: 404,
    error: 'Test case not found',
  })
  expect(findFirst).toHaveBeenLastCalledWith(
    expect.objectContaining({ where: { id, targetProjectId: 'active', archivedAt: null } }),
  )
})

it('returns bounded validation errors for malformed create and update payloads', async () => {
  vi.clearAllMocks()
  const malformed = { title: '', testSuiteIds: [], steps: [], flowBlocks: [] } as never
  await expect(createTestCaseAction(malformed)).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Invalid test case input.',
  })
  await expect(updateTestCaseAction(malformed, 'case-id')).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Invalid test case input.',
  })
  expect(findFirst).not.toHaveBeenCalled()
})

it('rejects whitespace-only titles on create and edit through the shared form schema', async () => {
  vi.clearAllMocks()
  const invalid = { title: '   ', testSuiteIds: [], steps: [], flowBlocks: [] }
  expect(testCaseSchema.shape.title.safeParse(invalid.title).success).toBe(false)
  expect(testCaseSchema.safeParse(invalid).success).toBe(false)
  expect(testCaseSchema.shape.title.safeParse('  abc  ').success).toBe(true)
  await expect(createTestCaseAction(invalid)).resolves.toMatchObject({ status: 400, success: false })
  await expect(updateTestCaseAction(invalid, 'case-id')).resolves.toMatchObject({ status: 400, success: false })
  expect(active).not.toHaveBeenCalled()
})

it('keeps scoped list ServiceError statuses and hides unexpected list failures', async () => {
  vi.clearAllMocks()
  active.mockRejectedValueOnce(new ServiceError('Select an active project.', 'VALIDATION', 400))
  await expect(getAllTestCasesAction()).resolves.toEqual({
    status: 400,
    success: false,
    error: 'Select an active project.',
  })
  active.mockRejectedValueOnce(new ServiceError('Project scope changed.', 'CONFLICT', 409))
  await expect(getAllTestCasesAction()).resolves.toEqual({
    status: 409,
    success: false,
    error: 'Project scope changed.',
  })
  active.mockRejectedValueOnce(new Error('unexpected'))
  await expect(getAllTestCasesAction()).resolves.toMatchObject({ status: 500, success: false })
  expect(findFirst).not.toHaveBeenCalled()
})
