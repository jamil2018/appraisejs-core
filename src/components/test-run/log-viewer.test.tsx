// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TestRunStatus } from '@prisma/client'

import { LogViewer } from './log-viewer'
import { TestRunLogPanel } from './test-run-log-panel'
import type { TestRunDetailsData } from './test-run-details-helpers'

vi.mock('@/actions/test-run/test-run-status-actions', () => ({ getTestRunStatusAction: vi.fn() }))

const { getTestRunLogsAction } = vi.hoisted(() => ({
  getTestRunLogsAction: vi.fn(),
}))

vi.mock('@/actions/test-run/test-run-actions', () => ({
  getTestRunLogsAction,
}))

vi.mock('./download-logs-button', () => ({
  DownloadLogsButton: ({ testRunId, targetProjectId }: { testRunId: string; targetProjectId?: string }) => (
    <div>
      Download logs for {testRunId} in {targetProjectId}
    </div>
  ),
}))

class MockEventSource {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 2

  onopen: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  readyState = MockEventSource.CONNECTING
  url: string
  closed = false
  listeners = new Map<string, Array<(event: MessageEvent) => void>>()

  constructor(url: string) {
    this.url = url
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    const existingListeners = this.listeners.get(type) ?? []
    existingListeners.push(listener)
    this.listeners.set(type, existingListeners)
  }

  close() {
    this.closed = true
    this.readyState = MockEventSource.CLOSED
  }

  emit(type: string, data?: unknown) {
    const event = { data: data === undefined ? '' : JSON.stringify(data) } as MessageEvent
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

function captureEventSources() {
  const eventSources: MockEventSource[] = []

  vi.stubGlobal(
    'EventSource',
    class extends MockEventSource {
      constructor(url: string) {
        super(url)
        eventSources.push(this)
      }
    },
  )

  return eventSources
}

describe('LogViewer', () => {
  beforeEach(() => {
    getTestRunLogsAction.mockReset()
  })

  it('shows native receipt status until scoped saved logs are ready without opening a process stream', async () => {
    const sources = captureEventSources()
    const run = {
      runId: 'native-run',
      targetProjectId: 'scope',
      status: TestRunStatus.RUNNING,
      runSummary: { nativeSource: { engine: 'selenium', artifactHash: 'sha256:reviewed' } },
    } as TestRunDetailsData
    const view = render(<TestRunLogPanel testRun={run} />)
    expect(screen.getByText('Native selenium · RUNNING')).toBeVisible()
    expect(screen.getByText('sha256:reviewed')).toBeVisible()
    view.rerender(<TestRunLogPanel testRun={{ ...run, status: TestRunStatus.CANCELLING }} />)
    expect(screen.getByText('Native selenium · CANCELLING')).toBeVisible()
    expect(getTestRunLogsAction).not.toHaveBeenCalled()
    getTestRunLogsAction.mockResolvedValue({
      status: 200,
      data: [{ type: 'status', message: 'Native cancellation verified', timestamp: new Date() }],
    })
    view.rerender(<TestRunLogPanel testRun={{ ...run, status: TestRunStatus.CANCELLED }} />)
    expect(await screen.findByText('Native cancellation verified')).toBeVisible()
    expect(getTestRunLogsAction).toHaveBeenCalledWith('native-run', 'scope')
    expect(sources).toHaveLength(0)
  })

  it('waits for Journey launch and preserves archived logs on cancelled runs with a capsule', async () => {
    const sources = captureEventSources()
    const run = {
      runId: 'waiting',
      targetProjectId: 'scope',
      intent: 'QUALITY_JOURNEY',
      status: TestRunStatus.QUEUED,
      hasRuntimeCapsule: false,
      runSummary: { attempt: null },
    } as TestRunDetailsData
    const view = render(<TestRunLogPanel testRun={run} />)
    fireEvent.click(screen.getByText('Technical logs'))
    expect(await screen.findByText('Waiting for the run to start.')).toBeVisible()
    const cancelled = { ...run, status: TestRunStatus.CANCELLED }
    view.rerender(<TestRunLogPanel testRun={cancelled} />)
    expect(screen.getByText('This cancelled Journey has no recorded execution logs.')).toBeVisible()
    expect(sources).toHaveLength(0)
    expect(getTestRunLogsAction).not.toHaveBeenCalled()
    getTestRunLogsAction.mockResolvedValue({
      status: 200,
      data: [{ type: 'status', message: 'Original saved log', timestamp: new Date() }],
    })
    view.rerender(<TestRunLogPanel testRun={{ ...cancelled, hasRuntimeCapsule: true }} />)
    expect(await screen.findByText('Original saved log')).toBeVisible()
    expect(getTestRunLogsAction).toHaveBeenCalledWith('waiting', 'scope')
  })

  it('switches to saved logs if the run finishes before the stream opens', async () => {
    const source = new MockEventSource('test')
    vi.stubGlobal(
      'EventSource',
      vi.fn(function () {
        return source
      }),
    )
    getTestRunLogsAction.mockResolvedValue({
      status: 200,
      data: [{ type: 'stderr', message: 'Final diagnostic', timestamp: new Date() }],
    })
    render(<LogViewer targetProjectId="scope" testRunId="fast" status={TestRunStatus.RUNNING} />)
    source.emit('archived', {})
    expect(await screen.findByText('Final diagnostic')).toBeInTheDocument()
    expect(getTestRunLogsAction).toHaveBeenCalledWith('fast', 'scope')
    expect(source.closed).toBe(true)
  })

  it('loads persisted logs for completed test runs', async () => {
    getTestRunLogsAction.mockResolvedValue({
      status: 200,
      data: [
        {
          type: 'stdout',
          message: 'Run finished',
          timestamp: '2024-01-01T00:00:00.000Z',
        },
      ],
    })

    render(<LogViewer targetProjectId="project-a" testRunId="run-1" status={TestRunStatus.COMPLETED} />)

    expect(await screen.findByText('Run finished')).toBeInTheDocument()
    expect(screen.getByText('Log stream ended')).toBeInTheDocument()
    expect(screen.getByText('Download logs for run-1 in project-a')).toBeInTheDocument()
  })

  it('renders duplicate log entries without dropping repeated messages', async () => {
    const duplicateTimestamp = '2026-05-30T09:22:19.484Z'
    const duplicateMessage =
      'Scenario completed: [Demo Run With Template] Demo run using a template test case - unknown'
    getTestRunLogsAction.mockResolvedValue({
      status: 200,
      data: [
        {
          type: 'status',
          message: duplicateMessage,
          timestamp: duplicateTimestamp,
        },
        {
          type: 'status',
          message: duplicateMessage,
          timestamp: duplicateTimestamp,
        },
      ],
    })

    render(<LogViewer testRunId="run-duplicates" status={TestRunStatus.COMPLETED} />)

    expect(await screen.findAllByText(duplicateMessage)).toHaveLength(2)
  })

  it('keeps earlier logs visible across a transport interruption and reports a permanent disconnect', async () => {
    const eventSources = captureEventSources()
    render(<LogViewer targetProjectId="scope" testRunId="running" status={TestRunStatus.RUNNING} />)
    const source = eventSources[0]
    source.readyState = MockEventSource.OPEN
    source.onopen?.(new Event('open'))
    source.emit('log', { type: 'stdout', message: 'Earlier output' })
    expect(await screen.findByText('Connected')).toBeVisible()
    source.readyState = MockEventSource.CONNECTING
    source.onerror?.(new Event('error'))
    expect(await screen.findByText('Reconnecting...')).toBeVisible()
    expect(await screen.findByText('Earlier output')).toBeVisible()
    expect(source.closed).toBe(false)
    source.readyState = MockEventSource.OPEN
    source.onopen?.(new Event('open'))
    expect(await screen.findByText('Connected')).toBeVisible()
    source.readyState = MockEventSource.CLOSED
    source.onerror?.(new Event('error'))
    expect(await screen.findByText('Disconnected')).toBeVisible()
    expect(screen.getByText(/Reopen Technical logs/)).toBeVisible()
    expect(screen.queryByText('Log stream ended')).toBeNull()
    expect(getTestRunLogsAction).not.toHaveBeenCalled()
  })

  it('skips replayed stream positions while keeping repeated output and messages missed during reconnect', async () => {
    const sources = captureEventSources()
    render(<LogViewer testRunId="replay" status={TestRunStatus.RUNNING} />)
    const source = sources[0]
    source.emit('connected', { message: 'Connection ready' })
    source.emit('log', { type: 'stderr', message: 'Warning', position: 0 })
    source.emit('log', { type: 'stdout', message: 'Progress', position: 0 })
    source.emit('connected', { message: 'Connection ready' })
    source.emit('log', { type: 'stdout', message: 'Progress', position: 0 })
    source.emit('log', { type: 'stdout', message: 'Progress', position: 1 })
    source.emit('log', { type: 'stderr', message: 'Warning', position: 0 })
    source.emit('log', { type: 'stderr', message: 'During interruption', position: 1 })
    expect(await screen.findByText('During interruption')).toBeVisible()
    expect(screen.getAllByText('Progress')).toHaveLength(2)
    expect(screen.getAllByText('Warning')).toHaveLength(1)
    expect(screen.getAllByText('Connection ready')).toHaveLength(1)
  })

  it('limits mounted rows and lets keyboard users find older messages', async () => {
    getTestRunLogsAction.mockResolvedValue({
      data: Array.from({ length: 1001 }, (_, i) => ({
        type: 'stdout',
        message: 'line ' + i,
        timestamp: '2024-01-01T00:00:00.000Z',
      })),
    })
    render(<LogViewer testRunId="long" status={TestRunStatus.COMPLETED} />)
    expect(await screen.findByText('line 1000')).toBeInTheDocument()
    expect(screen.getAllByText(/^line /)).toHaveLength(500)
    fireEvent.click(screen.getByRole('button', { name: 'Earlier' }))
    expect(screen.getByText('line 1')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'LINE 0' } })
    expect(screen.getByText('line 0')).toBeInTheDocument()
    expect(screen.getAllByText(/^line /)).toHaveLength(1)
  })

  it('streams live logs and dispatches the exit event when the run completes', async () => {
    const emittedEvents: Array<Event> = []
    const addEventListenerSpy = vi.spyOn(window, 'dispatchEvent')
    const eventSources = captureEventSources()

    render(<LogViewer testRunId="run-2" status={TestRunStatus.RUNNING} />)

    const eventSource = eventSources[0]
    expect(eventSource?.url).toBe('/api/test-runs/run-2/logs')

    eventSource.readyState = MockEventSource.OPEN
    eventSource.onopen?.(new Event('open'))
    eventSource.emit('log', { type: 'stdout', message: 'Scenario started' })
    eventSource.emit('exit', { code: 0 })

    await waitFor(() => {
      expect(screen.getByText('Scenario started')).toBeInTheDocument()
      expect(screen.getByText('Process exited with code 0')).toBeInTheDocument()
      expect(screen.getByText('Log stream ended')).toBeInTheDocument()
    })

    expect(addEventListenerSpy).toHaveBeenCalled()
    expect(eventSource.closed).toBe(true)

    addEventListenerSpy.mock.calls.forEach(call => emittedEvents.push(call[0]))
    const exitEvent = emittedEvents.find(event => event.type === 'testrun:exit') as CustomEvent | undefined
    expect(exitEvent?.detail).toEqual({ testRunId: 'run-2' })
  })
})
