import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  activeProject: vi.fn(),
  testCase: vi.fn(),
  environment: vi.fn(),
  readAccount: vi.fn(),
  saveAccount: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.activeProject }))
vi.mock('@/config/db-config', () => ({
  default: {
    testCase: { findFirstOrThrow: mocks.testCase },
    environment: { findFirstOrThrow: mocks.environment },
  },
}))
vi.mock('@/lib/automation-account', async () => {
  const actual = await vi.importActual<typeof import('@/lib/automation-account')>('@/lib/automation-account')
  return {
    accountSchema: actual.accountSchema,
    readAutomationAccount: mocks.readAccount,
    saveAutomationAccount: mocks.saveAccount,
  }
})

import { testAutomationAccount } from './test-account-actions'

const projectId = 'project-a'
const input = { projectId, environmentId: 'environment-a', scopeVersion: 1, caseId: 'case-a' }
const reference = 'APPRAISE_QA_WOR032_SYNTHETIC_PASSWORD'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.activeProject.mockResolvedValue({ id: projectId })
  mocks.testCase.mockResolvedValue({
    steps: [{ invocationJson: JSON.stringify({ step: { id: 'browser.forms.fill.configured.credential' } }) }],
  })
  mocks.environment.mockResolvedValue({
    baseUrl: 'http://127.0.0.1:43175/',
    username: 'fixture-user',
    credentialState: 'REFERENCE_CONFIGURED',
    passwordEnvironmentVariable: reference,
  })
})
afterEach(() => vi.unstubAllEnvs())

it('keeps a missing process reference unready without returning its name or a secret', async () => {
  vi.stubEnv(reference, undefined)
  expect(await testAutomationAccount(input)).toBe('missing_reference')
  expect(mocks.environment).toHaveBeenCalledWith({
    where: { id: input.environmentId, targetProjectId: projectId, scopeVersion: 1, archivedAt: null },
    select: { baseUrl: true, username: true, credentialState: true, passwordEnvironmentVariable: true },
  })
  expect(mocks.readAccount).not.toHaveBeenCalled()
  expect(mocks.saveAccount).not.toHaveBeenCalled()
})

it('accepts a present synthetic process reference without returning its value', async () => {
  vi.stubEnv(reference, 'fixture-secret-value')
  expect(await testAutomationAccount(input)).toBe('existing')
  expect(mocks.readAccount).not.toHaveBeenCalled()
  expect(mocks.saveAccount).not.toHaveBeenCalled()
})

it('preserves the saved local account path for an environment without a process reference', async () => {
  mocks.environment.mockResolvedValue({
    baseUrl: 'http://127.0.0.1:43175/',
    username: null,
    credentialState: 'NONE',
    passwordEnvironmentVariable: null,
  })
  mocks.readAccount.mockReturnValue({ username: 'fixture-user', password: 'fixture-secret-value' })
  expect(await testAutomationAccount(input)).toBe('saved')
  expect(mocks.readAccount).toHaveBeenCalledOnce()
})

it('does not reveal reference readiness for another project', async () => {
  vi.stubEnv(reference, 'fixture-secret-value')
  mocks.activeProject.mockResolvedValue({ id: 'project-b' })
  expect(await testAutomationAccount(input)).toBe('unavailable')
  expect(mocks.testCase).not.toHaveBeenCalled()
  expect(mocks.environment).not.toHaveBeenCalled()
})
