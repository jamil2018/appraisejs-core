// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ status: vi.fn(), refresh: vi.fn() }))
vi.mock('../quality-journey-status-actions', () => ({ readQualityJourneyStatusAction: mocks.status }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))

import {
  JourneyStatusObservationProvider,
  useJourneyStatusFreshness,
  useJourneyStatusObservationContext,
} from './journey-status-observation'

function StatusProbe() {
  const { snapshot, isOutdated, isChecking, checkForUpdates } = useJourneyStatusObservationContext()
  const { newerVersionAvailable, loadNewerVersion } = useJourneyStatusFreshness()
  return (
    <>
      <p role="status">{`${snapshot?.runtimeStatus ?? 'NONE'}${isOutdated ? ' (outdated)' : ''}`}</p>
      <button type="button" disabled={isChecking} onClick={() => void checkForUpdates(true)}>
        Check for updates
      </button>
      {newerVersionAvailable ? (
        <button type="button" onClick={loadNewerVersion}>
          Load newer version
        </button>
      ) : null}
    </>
  )
}

describe('JourneyStatusObservationProvider polling', () => {
  const snapshot = (overrides: Record<string, unknown> = {}) => ({
    journeyId: 'journey-1',
    targetProjectId: 'project-1',
    runtimeStatus: 'QUEUED',
    observedAt: '2026-09-07T12:00:00.000Z',
    closed: false,
    lifecycle: {
      stage: 'SCENARIO_REVIEW',
      status: 'ACTIVE',
      version: 2,
      stateHash: 'sha256:state',
      activeCycleId: 'cycle-1',
      activeRevisionIds: {},
      analysisReviewHash: null,
    },
    attention: { unresolvedQuestionCount: 0, activeBlockers: [], activeWork: [] },
    ...overrides,
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.status.mockResolvedValue({ success: true, data: snapshot() })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  function view(projectId = 'project-1', version = 2, refreshChatSnapshot = false, stage = 'SCENARIO_REVIEW') {
    return (
      <JourneyStatusObservationProvider
        journeyId="journey-1"
        projectId={projectId}
        stage={stage}
        stateHash="sha256:state"
        version={version}
        refreshChatSnapshot={refreshChatSnapshot}
      >
        <StatusProbe />
        <textarea aria-label="Pending feedback" />
      </JourneyStatusObservationProvider>
    )
  }

  function renderProvider() {
    return render(view())
  }

  it('loads newly ready scenario review directly while the message composer is present', async () => {
    render(view('project-1', 1, false, 'SCENARIO_DESIGN'))
    await act(async () => {})
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })

  it('loads recorded results when execution finishes and triage starts', async () => {
    mocks.status.mockResolvedValue({
      success: true,
      data: snapshot({ lifecycle: { ...snapshot().lifecycle, stage: 'TRIAGE' } }),
    })
    render(view('project-1', 1, false, 'EXECUTION'))

    await act(async () => {})
    await act(async () => vi.advanceTimersByTimeAsync(10_000))

    expect(mocks.refresh).toHaveBeenCalledOnce()
  })

  it('checks on visible load, polls every ten seconds, and supports a manual check', async () => {
    renderProvider()

    await act(async () => {})
    expect(mocks.status).toHaveBeenCalledTimes(1)
    expect(mocks.status).toHaveBeenLastCalledWith({ journeyId: 'journey-1', projectId: 'project-1' })
    expect(screen.getByRole('status')).toHaveTextContent(/^QUEUED$/)

    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(mocks.status).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    await act(async () => {})
    expect(mocks.status).toHaveBeenCalledTimes(3)
  })

  it('does not fetch while hidden and backs off while retaining the last known state after a failure', async () => {
    let visibility = 'hidden'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    mocks.status.mockResolvedValueOnce({ success: true, data: snapshot() }).mockResolvedValueOnce({ success: false })
    renderProvider()

    await act(async () => vi.advanceTimersByTimeAsync(20_000))
    expect(mocks.status).not.toHaveBeenCalled()

    visibility = 'visible'
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await act(async () => {})
    expect(mocks.status).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    await act(async () => {})
    expect(mocks.status).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('status')).toHaveTextContent('QUEUED (outdated)')

    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(mocks.status).toHaveBeenCalledTimes(2)
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(mocks.status).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('status')).toHaveTextContent(/^QUEUED$/)
  })

  it('stops automatic polling once the observed journey is closed', async () => {
    mocks.status.mockResolvedValue({ success: true, data: snapshot({ closed: true }) })
    renderProvider()

    await act(async () => {})
    expect(mocks.status).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(mocks.status).toHaveBeenCalledTimes(1)
  })

  it('does not overlap an automatic request with another automatic or manual check', async () => {
    let complete: ((value: unknown) => void) | undefined
    mocks.status.mockImplementation(
      () =>
        new Promise(resolve => {
          complete = resolve
        }),
    )
    renderProvider()

    await act(async () => {})
    expect(mocks.status).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTimeAsync(30_000))
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(mocks.status).toHaveBeenCalledTimes(1)

    await act(async () => complete?.({ success: true, data: snapshot() }))
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled()
  })

  it('makes an observed newer version explicit and reloads only after the user requests it', async () => {
    mocks.status.mockResolvedValue({
      success: true,
      data: snapshot({ lifecycle: { ...snapshot().lifecycle, stateHash: 'sha256:newer-state' } }),
    })
    renderProvider()

    await act(async () => {})
    expect(mocks.refresh).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Load newer version' }))
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })

  it('refreshes a saved chat once on reconnect and ignores repeated or late snapshots', async () => {
    const current = snapshot({ lifecycle: { ...snapshot().lifecycle, version: 3, stateHash: 'sha256:revised' } })
    mocks.status
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: true, data: current })
      .mockResolvedValueOnce({ success: true, data: snapshot() })
      .mockResolvedValueOnce({ success: true, data: current })
    render(view('project-1', 2, true))
    await act(async () => {})
    expect(mocks.refresh).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox', { name: 'Pending feedback' }), {
      target: { value: 'Keep this draft' },
    })

    const reconnect = () => act(async () => window.dispatchEvent(new Event('online')))
    await reconnect()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    await reconnect()
    await reconnect()
    expect(mocks.status).toHaveBeenCalledTimes(4)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(screen.getByRole('textbox', { name: 'Pending feedback' })).toHaveValue('Keep this draft')
  })

  it('waits for the connection before loading a change that arrived offline', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    mocks.status.mockImplementation(async () => ({
      success: true,
      data: snapshot({ lifecycle: { ...snapshot().lifecycle, version: 3, stateHash: 'sha256:revised' } }),
    }))
    render(view('project-1', 2, true))
    await act(async () => {})
    expect(mocks.refresh).not.toHaveBeenCalled()

    online.mockReturnValue(true)
    await act(async () => window.dispatchEvent(new Event('online')))
    expect(mocks.refresh).toHaveBeenCalledOnce()
    online.mockRestore()
  })

  it('refreshes runtime independently while preserving pending feedback and pinned content', async () => {
    renderProvider()
    await act(async () => {})
    fireEvent.change(screen.getByRole('textbox', { name: 'Pending feedback' }), {
      target: { value: 'Keep this draft' },
    })
    mocks.status.mockResolvedValueOnce({ success: true, data: snapshot({ runtimeStatus: 'RUNNING' }) })
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('status')).toHaveTextContent('RUNNING')
    expect(screen.queryByRole('button', { name: 'Load newer version' })).not.toBeInTheDocument()

    mocks.status.mockResolvedValueOnce({
      success: true,
      data: snapshot({
        runtimeStatus: 'WAITING',
        lifecycle: { ...snapshot().lifecycle, version: 3, stateHash: 'sha256:new' },
      }),
    })
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('status')).toHaveTextContent('WAITING')
    expect(screen.getByRole('textbox', { name: 'Pending feedback' })).toHaveValue('Keep this draft')
    expect(screen.getByRole('button', { name: 'Load newer version' })).toBeEnabled()
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('drops old project status immediately and ignores an in-flight response after switching', async () => {
    const { rerender } = renderProvider()
    await act(async () => {})
    expect(screen.getByRole('status')).toHaveTextContent('QUEUED')
    const late = Promise.withResolvers<unknown>()
    mocks.status.mockReturnValueOnce(late.promise)
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    mocks.status.mockResolvedValueOnce({
      success: true,
      data: snapshot({ targetProjectId: 'project-2', runtimeStatus: 'BLOCKED' }),
    })
    rerender(view('project-2'))
    expect(screen.getByRole('status')).toHaveTextContent('NONE')
    await act(async () => {})
    expect(screen.getByRole('status')).toHaveTextContent(/^BLOCKED$/)

    await act(async () => late.resolve({ success: true, data: snapshot({ runtimeStatus: 'RUNNING' }) }))
    expect(screen.getByRole('status')).toHaveTextContent(/^BLOCKED$/)
    mocks.status.mockResolvedValueOnce({ success: true, data: snapshot({ runtimeStatus: 'RECOVERY' }) })
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('status')).toHaveTextContent('BLOCKED (outdated)')
  })

  it('discards a stale closed response after the route refreshes and keeps polling', async () => {
    const late = Promise.withResolvers<unknown>()
    mocks.status.mockReturnValueOnce(late.promise)
    const { rerender } = renderProvider()
    rerender(view('project-1', 3))
    await act(async () => late.resolve({ success: true, data: snapshot({ closed: true }) }))
    expect(screen.getByRole('status')).toHaveTextContent('NONE')
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled()

    mocks.status.mockResolvedValueOnce({
      success: true,
      data: snapshot({ lifecycle: { ...snapshot().lifecycle, version: 3 }, runtimeStatus: 'RECOVERY' }),
    })
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('status')).toHaveTextContent(/^RECOVERY$/)

    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('status')).toHaveTextContent('RECOVERY (outdated)')
  })
})
