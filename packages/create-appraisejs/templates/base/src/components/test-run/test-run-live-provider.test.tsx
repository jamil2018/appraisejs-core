// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TestRunLiveProvider, useLiveTestRun } from './test-run-live-provider'
import { TestRunLogPanel } from './test-run-log-panel'
import type { TestRunDetailsData } from './test-run-details-helpers'

const { getTestRunStatusAction, getTestRunByIdAction } = vi.hoisted(() => ({
  getTestRunStatusAction: vi.fn(),
  getTestRunByIdAction: vi.fn(),
}))
vi.mock('@/actions/test-run/test-run-status-actions', () => ({ getTestRunStatusAction }))
vi.mock('@/actions/test-run/test-run-actions', () => ({ getTestRunByIdAction }))
vi.mock('./test-run-details-helpers', async importOriginal => ({
  ...(await importOriginal<typeof import('./test-run-details-helpers')>()),
  getTestRunDetailsData: (data: unknown) => data,
}))

afterEach(() => {
  vi.useRealTimers()
  getTestRunStatusAction.mockReset()
  getTestRunByIdAction.mockReset()
})

function View({ initial }: { initial: TestRunDetailsData }) {
  const run = useLiveTestRun(initial)
  return (
    <div>
      {run.status} {run.testCases[0]?.result}
    </div>
  )
}

it('uses one slim request per interval for two consumers and refreshes only on a case change', async () => {
  vi.useFakeTimers()
  const initial = {
    id: 'run',
    runId: 'runtime',
    targetProjectId: 'project',
    status: 'RUNNING',
    result: 'PENDING',
    completedAt: null,
    reports: [],
    testCases: [{ id: 'case', status: 'RUNNING', result: 'UNTESTED' }],
  } as unknown as TestRunDetailsData
  const status = {
    id: 'run',
    status: 'RUNNING',
    result: 'PENDING',
    completedAt: null,
    reportAvailable: false,
    testCases: [{ id: 'case', status: 'RUNNING', result: 'UNTESTED' }],
  }
  getTestRunStatusAction.mockResolvedValue({ success: true, data: status })
  const ui = render(
    <TestRunLiveProvider initialTestRun={initial}>
      <View initial={initial} />
      <View initial={initial} />
    </TestRunLiveProvider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000)
  })
  expect(getTestRunStatusAction).toHaveBeenCalledTimes(2)
  expect(getTestRunByIdAction).not.toHaveBeenCalled()
  getTestRunStatusAction.mockResolvedValue({
    success: true,
    data: { ...status, testCases: [{ id: 'case', status: 'COMPLETED', result: 'PASSED' }] },
  })
  getTestRunByIdAction.mockResolvedValue({
    success: true,
    data: { ...initial, testCases: [{ ...initial.testCases[0], status: 'COMPLETED', result: 'PASSED' }] },
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  expect(getTestRunByIdAction).toHaveBeenCalledTimes(1)
  expect(screen.getAllByText(/RUNNING PASSED/)).toHaveLength(2)
  ui.unmount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000)
  })
  expect(getTestRunStatusAction).toHaveBeenCalledTimes(3)
})

it('stops checking for a late report after thirty seconds', async () => {
  vi.useFakeTimers()
  const initial = {
    id: 'run',
    runId: 'runtime',
    targetProjectId: 'project',
    status: 'COMPLETED',
    result: 'PASSED',
    completedAt: new Date(),
    reports: [],
    testCases: [],
  } as unknown as TestRunDetailsData
  getTestRunStatusAction.mockResolvedValue({
    success: true,
    data: {
      id: 'run',
      status: 'COMPLETED',
      result: 'PASSED',
      completedAt: initial.completedAt,
      reportAvailable: false,
      testCases: [],
    },
  })
  const ui = render(
    <TestRunLiveProvider initialTestRun={initial}>
      <View initial={initial} />
    </TestRunLiveProvider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(40000)
  })
  expect(getTestRunStatusAction).toHaveBeenCalledTimes(15)
  ui.unmount()
})

it('ignores an in-flight reply after navigation and stops once the delayed report arrives', async () => {
  vi.useFakeTimers()
  const run = {
    id: 'old',
    runId: 'previous',
    targetProjectId: 'one',
    status: 'RUNNING',
    testCases: [],
    reports: [],
  } as unknown as TestRunDetailsData
  const next = { ...run, id: 'new', runId: 'current', targetProjectId: 'two', status: 'COMPLETED' as const }
  const request = Promise.withResolvers<unknown>()
  getTestRunStatusAction
    .mockReturnValueOnce(request.promise)
    .mockResolvedValue({ success: true, data: { ...next, reportAvailable: true } })
  getTestRunByIdAction.mockResolvedValue({ data: { ...next, reports: [{ id: 'report' }] } })
  const view = (value: TestRunDetailsData) => (
    <TestRunLiveProvider key={value.id} initialTestRun={value}>
      <View initial={value} />
    </TestRunLiveProvider>
  )
  const ui = render(view(run))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000)
  })
  expect(getTestRunStatusAction).toHaveBeenCalledTimes(1)
  ui.rerender(view(next))
  await act(async () => {
    request.resolve({ success: true, data: { ...run, status: 'CANCELLED' } })
    await vi.advanceTimersByTimeAsync(2000)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000)
  })
  expect(getTestRunStatusAction).toHaveBeenCalledTimes(2)
  expect(getTestRunByIdAction).toHaveBeenCalledExactlyOnceWith('new', 'two')
  ui.unmount()
})

vi.mock('./log-viewer', () => ({ LogViewer: ({ status }: { status: string }) => <span>logs {status}</span> }))
it('switches the technical log panel to terminal status on a confirmed cancellation', async () => {
  vi.useFakeTimers()
  const initial = {
    id: 'one',
    targetProjectId: 'project',
    runId: 'live',
    status: 'CANCELLING',
    result: 'PENDING',
    reports: [],
    testCases: [],
    completedAt: null,
  } as unknown as TestRunDetailsData
  const done = { ...initial, status: 'CANCELLED', result: 'CANCELLED' }
  getTestRunStatusAction.mockResolvedValue({ success: true, data: { ...done, reportAvailable: false } })
  getTestRunByIdAction.mockResolvedValue({ success: true, data: done })
  const ui = render(
    <TestRunLiveProvider initialTestRun={initial}>
      <TestRunLogPanel initialTestRun={initial} />
    </TestRunLiveProvider>,
  )
  expect(screen.getByText('logs CANCELLING')).toBeInTheDocument()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000)
  })
  expect(screen.getByText('logs CANCELLED')).toBeInTheDocument()
  ui.unmount()
})
