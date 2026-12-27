// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RunProgress } from '@/lib/test-run/run-progress'

import { useRunProgress } from './use-run-progress'

function completed(name: string): RunProgress {
  return { name, status: 'COMPLETED', result: 'PASSED', cases: [], selected: null }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useRunProgress', () => {
  it('lets an obsolete read settle without overwriting the selected run', async () => {
    let resolvePrevious!: (value: RunProgress) => void
    const previousBody = vi.fn(
      () =>
        new Promise<RunProgress>(resolve => {
          resolvePrevious = resolve
        }),
    )
    const latest = completed('Selected run')
    const fetchProgress = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: previousBody })
      .mockResolvedValueOnce(Response.json(latest))
    vi.stubGlobal('fetch', fetchProgress)

    const { result, rerender } = renderHook(({ runId }) => useRunProgress(runId, 'project'), {
      initialProps: { runId: 'previous' },
    })
    await waitFor(() => expect(previousBody).toHaveBeenCalled())
    expect(fetchProgress).toHaveBeenCalledWith('/api/test-runs/previous/progress?targetProjectId=project', {
      cache: 'no-store',
    })

    rerender({ runId: 'selected' })
    await waitFor(() => expect(result.current.progress).toEqual(latest))
    await act(async () => resolvePrevious(completed('Previous run')))

    expect(result.current.progress).toEqual(latest)
    expect(result.current.unavailable).toBe(false)
  })

  it('reports a current failure, retries, and stops polling when the run completes', async () => {
    vi.useFakeTimers()
    const latest = completed('Recovered run')
    const fetchProgress = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(latest))
    vi.stubGlobal('fetch', fetchProgress)

    const { result } = renderHook(() => useRunProgress('selected', 'project'))
    await act(async () => {})
    expect(result.current.unavailable).toBe(true)

    await act(async () => vi.advanceTimersByTimeAsync(1600))
    expect(result.current).toMatchObject({ progress: latest, unavailable: false })

    await act(async () => vi.advanceTimersByTimeAsync(3200))
    expect(fetchProgress).toHaveBeenCalledTimes(2)
  })

  it('reads progress again at once when the page already shows a new status', async () => {
    vi.useFakeTimers()
    const latest = completed('Finished run')
    const fetchProgress = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...latest, status: 'RUNNING' }))
      .mockResolvedValueOnce(Response.json(latest))
    vi.stubGlobal('fetch', fetchProgress)

    const { result, rerender } = renderHook(({ status }) => useRunProgress('run', 'project', undefined, status), {
      initialProps: { status: 'RUNNING' },
    })
    await act(async () => {})
    rerender({ status: 'COMPLETED' })
    await act(async () => {})

    expect(result.current.progress).toEqual(latest)
  })

  it('clears a scheduled poll when the cockpit unmounts', async () => {
    vi.useFakeTimers()
    const fetchProgress = vi.fn().mockResolvedValueOnce(Response.json({ ...completed('Running'), status: 'RUNNING' }))
    vi.stubGlobal('fetch', fetchProgress)

    const { unmount } = renderHook(() => useRunProgress('selected', 'project'))
    await act(async () => {})
    unmount()

    await act(async () => vi.advanceTimersByTimeAsync(3200))
    expect(fetchProgress).toHaveBeenCalledTimes(1)
  })
})
