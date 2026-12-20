// @vitest-environment jsdom

import { BrowserEngine } from '@prisma/client'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import TestRunForm from './test-run-form'

const { testAccount, push, refresh, toast, checkTestRunNameUniqueAction } = vi.hoisted(() => ({
  testAccount: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  toast: vi.fn(),
  checkTestRunNameUniqueAction: vi.fn(),
}))

vi.mock('./test-account-actions', () => ({ testAutomationAccount: testAccount }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push,
    refresh,
  }),
}))

vi.mock('@/hooks/use-toast', () => ({
  toast,
}))

vi.mock('@/actions/test-run/test-run-actions', () => ({
  checkTestRunNameUniqueAction,
}))

vi.mock('@/components/test-suite/test-suite-picker', () => ({
  default: ({
    onSave,
  }: {
    onSave: (value: Array<{ testSuiteId: string; runAll: boolean; testCaseIds: string[] }>) => void
  }) => (
    <button
      type="button"
      onClick={() =>
        onSave([
          {
            testSuiteId: 'suite-1',
            runAll: true,
            testCaseIds: [],
          },
        ])
      }
    >
      Pick test suites
    </button>
  ),
}))

describe('TestRunForm', () => {
  it('offers prerequisite creation without navigating away from entered values', async () => {
    const user = userEvent.setup()
    render(
      <TestRunForm
        projectId="north"
        successTitle="Test Run Created"
        successMessage="Created"
        testSuites={[]}
        environments={[]}
        tags={[]}
        onSubmitAction={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Name'), 'Preserved run')
    expect(screen.getByRole('link', { name: 'Create test case' })).toHaveAttribute('target', '_blank')
    expect(screen.getByRole('link', { name: 'Create test case' })).toHaveAttribute(
      'href',
      '/test-cases/create?project=north',
    )
    expect(screen.getByRole('link', { name: 'Create test suite' })).toHaveAttribute(
      'href',
      '/test-suites/create?project=north',
    )
    await user.click(screen.getByRole('button', { name: 'Refresh choices' }))

    expect(refresh).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('Name')).toHaveValue('Preserved run')
  })

  it('submits test-suite scoped values and navigates to the created run', async () => {
    const user = userEvent.setup()
    const onSubmitAction = vi.fn().mockResolvedValue({
      status: 200,
      data: { id: 'run-1' },
    })

    checkTestRunNameUniqueAction.mockResolvedValue({
      status: 200,
      data: { isUnique: true },
    })

    render(
      <TestRunForm
        projectId="north"
        defaultValues={{
          name: 'Nightly Smoke',
          environmentId: 'env-1',
          tags: ['tag-1'],
          testWorkersCount: 1,
          browserEngine: BrowserEngine.CHROMIUM,
          testSuites: [{ testSuiteId: 'suite-1', runAll: true, testCaseIds: [] }],
        }}
        successTitle="Test Run Created"
        successMessage="The test run has been created successfully"
        testSuites={[]}
        environments={[{ id: 'env-1', name: 'Staging' } as never]}
        tags={[{ id: 'tag-1', name: 'Smoke' } as never]}
        onSubmitAction={onSubmitAction}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Pick test suites' }))
    await user.click(screen.getByRole('button', { name: 'Start' }))

    await waitFor(() => {
      expect(onSubmitAction).toHaveBeenCalledWith(
        undefined,
        {
          name: 'Nightly Smoke',
          environmentId: 'env-1',
          tags: [],
          testWorkersCount: 1,
          browserEngine: BrowserEngine.CHROMIUM,
          testSuites: [{ testSuiteId: 'suite-1', runAll: true, testCaseIds: [] }],
        },
        undefined,
      )
    })

    expect(toast).toHaveBeenCalledWith({
      title: 'Test Run Created',
      description: 'The test run has been created successfully',
    })
    expect(push).toHaveBeenCalledWith('/test-runs/run-1?project=north')
    push.mockClear()
    onSubmitAction.mockResolvedValueOnce({ status: 409, success: false, error: 'The selection changed.' })
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          description: 'The selection changed.',
          variant: 'destructive',
        }),
      ),
    )
    expect(push).not.toHaveBeenCalled()
  })

  it('shows a validation message when tags mode is active without selected tags', async () => {
    const user = userEvent.setup()
    const onSubmitAction = vi.fn()

    render(
      <TestRunForm
        projectId="north"
        defaultValues={{
          name: 'Tag Run',
          environmentId: 'env-1',
          tags: [],
          testWorkersCount: 1,
          browserEngine: BrowserEngine.CHROMIUM,
          testSuites: [],
        }}
        successTitle="Test Run Created"
        successMessage="The test run has been created successfully"
        testSuites={[]}
        environments={[{ id: 'env-1', name: 'Staging' } as never]}
        tags={[{ id: 'tag-1', name: 'Smoke' } as never]}
        onSubmitAction={onSubmitAction}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Start' }))

    expect(screen.getByText('Tags are required')).toBeInTheDocument()
    expect(onSubmitAction).not.toHaveBeenCalled()
  })
})

it('requests a missing account for a selected credential step without adding secrets to test run data', async () => {
  const user = userEvent.setup()
  testAccount.mockResolvedValueOnce('missing').mockResolvedValueOnce('saved')
  const onSubmitAction = vi.fn().mockResolvedValue({ status: 200, data: { id: 'run-2' } })
  const steps = [{ invocationJson: JSON.stringify({ step: { id: 'browser.forms.fill.configured.credential' } }) }]
  render(
    <TestRunForm
      projectId="north"
      defaultValues={{
        name: 'Account run',
        environmentId: 'env',
        tags: [],
        browserEngine: BrowserEngine.CHROMIUM,
        testWorkersCount: 1,
        testSuites: [{ testSuiteId: 'suite-1', runAll: true, testCaseIds: [] }],
      }}
      successTitle="OK"
      successMessage="OK"
      testSuites={[{ id: 'suite-1', tags: [], testCases: [{ id: 'test', tags: [], steps }] } as never]}
      environments={[{ id: 'env', name: 'Local', scopeVersion: 1, credentialState: 'NONE' } as never]}
      tags={[]}
      onSubmitAction={onSubmitAction}
    />,
  )
  const password = await screen.findByLabelText('Test password')
  const start = screen.getByRole('button', { name: 'Start' })
  expect(start).toBeDisabled()
  await user.type(screen.getByLabelText('Test username'), 'qa-user')
  await user.type(password, 'fixture-pass')
  await user.click(screen.getByRole('button', { name: 'Save test account' }))
  await waitFor(() => expect(start).toBeEnabled())
  expect(testAccount.mock.calls.at(-1)?.[0]).toMatchObject({
    environmentId: 'env',
    caseId: 'test',
    account: { username: 'qa-user', password: 'fixture-pass' },
  })
  await user.click(start)
  await waitFor(() => expect(onSubmitAction).toHaveBeenCalled())
  expect(JSON.stringify(onSubmitAction.mock.calls)).not.toMatch(/qa-user|fixture-pass/)
})

it.each([
  ['missing_reference', false],
  ['existing', true],
] as const)('keeps Start %s for a configured credential reference', async (status, ready) => {
  testAccount.mockResolvedValueOnce(status)
  const steps = [{ invocationJson: JSON.stringify({ step: { id: 'browser.forms.fill.configured.credential' } }) }]
  render(
    <TestRunForm
      projectId="north"
      defaultValues={{
        name: 'Reference run',
        environmentId: 'env',
        tags: [],
        browserEngine: BrowserEngine.CHROMIUM,
        testWorkersCount: 1,
        testSuites: [{ testSuiteId: 'suite-1', runAll: true, testCaseIds: [] }],
      }}
      successTitle="OK"
      successMessage="OK"
      testSuites={[{ id: 'suite-1', tags: [], testCases: [{ id: 'test', tags: [], steps }] } as never]}
      environments={[
        { id: 'env', name: 'Reference', scopeVersion: 1, credentialState: 'REFERENCE_CONFIGURED' } as never,
      ]}
      tags={[]}
      onSubmitAction={vi.fn()}
    />,
  )
  const start = screen.getByRole('button', { name: 'Start' })
  await waitFor(() => (ready ? expect(start).toBeEnabled() : expect(start).toBeDisabled()))
  if (!ready) {
    expect(screen.getByRole('alert')).toHaveTextContent('process environment variable')
    expect(screen.queryByLabelText('Test password')).not.toBeInTheDocument()
  }
  expect(testAccount).toHaveBeenCalledWith({
    projectId: 'north',
    environmentId: 'env',
    scopeVersion: 1,
    caseId: 'test',
  })
})
