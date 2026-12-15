// @vitest-environment jsdom

import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { JourneyArtifactsLayout } from './journey-artifacts'

const empty = { brief: [], requirements: [], scenarios: [], runs: [], reports: [] }

function showPanel() {
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => media)
  const { unmount } = render(
    <JourneyArtifactsLayout scope={{ projectId: 'project', journeyId: 'journey' }}>
      <div />
    </JourneyArtifactsLayout>,
  )
  return {
    unmount,
    desktop(matches: boolean) {
      act(() => {
        media.matches = matches
        media.dispatchEvent(new Event('change'))
      })
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('lets an obsolete artifact read finish without aborting or replacing the reopened panel', async () => {
  const previous = Promise.withResolvers<unknown>()
  const aborted = vi.fn()
  const read = vi
    .fn()
    .mockImplementationOnce((_url: string, options: RequestInit) => {
      options.signal?.addEventListener('abort', aborted)
      return Promise.resolve({ ok: true, json: () => previous.promise })
    })
    .mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal('fetch', read)
  const panel = showPanel()
  await act(async () => {})
  panel.desktop(false)
  panel.desktop(true)
  expect(await screen.findByText('No saved brief.')).toBeVisible()
  await act(async () => previous.reject(new Error('Previous read failed')))
  expect(aborted).not.toHaveBeenCalled()
  expect(screen.queryByText(/Unable to refresh/)).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it('retries current failures, keeps saved results and stops polling after navigation', async () => {
  vi.useFakeTimers()
  const read = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(empty))
    .mockRejectedValueOnce(new Error('Offline'))
  vi.stubGlobal('fetch', read)
  const panel = showPanel()
  await act(async () => {})
  expect(screen.getByText(/Unable to load Journey artifacts/)).toBeVisible()
  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(screen.getByText('No saved brief.')).toBeVisible()
  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(screen.getByText(/Unable to refresh/)).toBeVisible()
  expect(screen.getByText('No saved brief.')).toBeVisible()
  panel.unmount()
  document.dispatchEvent(new Event('visibilitychange'))
  await act(async () => vi.advanceTimersByTimeAsync(20_000))
  expect(read).toHaveBeenCalledTimes(3)
})
