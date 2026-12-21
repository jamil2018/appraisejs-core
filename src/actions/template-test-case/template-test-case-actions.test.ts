import { expect, it, vi } from 'vitest'
import { AuthoredInputError } from '@/services/shared/authored-step-persistence'
import { ServiceError } from '@/services/shared/errors'
import {
  getAllTemplateTestCasesAction,
  getTemplateTestCaseByIdAction,
  createTemplateTestCaseAction,
  updateTemplateTestCaseAction,
} from './template-test-case-actions'

const calls = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), refresh: vi.fn(), list: vi.fn() }))
vi.mock('@/services/template-test-case/template-test-case-service', () => ({
  listTemplateTestCases: calls.list,
  createTemplateTestCase: calls.create,
  updateTemplateTestCase: calls.update,
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: 'project' }) }))
vi.mock('next/cache', () => ({ revalidatePath: calls.refresh }))

const step = {
  label: 'Wait for page',
  gherkinStep: 'Wait for page',
  icon: 'MOUSE' as const,
  order: 0,
  parameters: [],
  invocation: {
    step: { id: 'browser.waits.page-ready', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    inputs: {},
  },
}
const valid = { title: '  Saved  ', steps: [step], flowBlocks: [] }

it.each([
  { title: undefined },
  { title: '    ' },
  { title: '  x ' },
  { title: 7 },
  { steps: undefined },
  { steps: [] },
  { steps: 'invalid' },
  { description: 42 },
])('refuses %j without mutation or refresh', async change => {
  vi.clearAllMocks()
  const value = { ...valid, ...change } as never
  for (const result of [await createTemplateTestCaseAction(value), await updateTemplateTestCaseAction(value, 'id')]) {
    expect(result).toMatchObject({ status: 400, success: false })
  }
  expect(calls.create).not.toHaveBeenCalled()
  expect(calls.update).not.toHaveBeenCalled()
  expect(calls.refresh).not.toHaveBeenCalled()
})

it('uses normalized titles and preserves the edit version', async () => {
  const normalized = { ...valid, title: 'Saved' }
  expect((await createTemplateTestCaseAction(valid)).status).toBe(200)
  expect((await updateTemplateTestCaseAction(valid, 'id', 'version')).status).toBe(200)
  expect(calls.create).toHaveBeenCalledWith(normalized, 'project')
  expect(calls.update).toHaveBeenCalledWith('id', normalized, 'project', 'version')
})

it('preserves a scoped refusal and hides unexpected storage details', async () => {
  calls.list.mockRejectedValueOnce(new ServiceError('Project changed', 'CONFLICT', 409))
  expect(await getAllTemplateTestCasesAction()).toMatchObject({ status: 409, success: false })
  calls.list.mockRejectedValueOnce(new Error('private database location'))
  const result = await getAllTemplateTestCasesAction()
  expect(result).toMatchObject({ status: 500, success: false })
  expect(result.error).not.toContain('private database location')
  expect(await getTemplateTestCaseByIdAction('   ')).toMatchObject({ status: 400, success: false })
})

it('refuses incompatible step inputs without exposing the submitted field', async () => {
  calls.create.mockRejectedValueOnce(new AuthoredInputError('unknown input private-field'))
  const result = await createTemplateTestCaseAction(valid)
  expect(result).toMatchObject({ status: 400, success: false })
  expect(result.error).not.toContain('private-field')
})
