// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { JourneyProviderChoices } from '@/lib/quality-journey/journey-provider-choices'

import { useJourneyProviderChoices } from './use-journey-provider-choices'

const scope = { targetProjectId: 'project-a', returnTo: '/quality-journeys/new?project=project-a' }
const cold: JourneyProviderChoices = { readiness: {}, availableModels: {}, refreshing: true }
const warm: JourneyProviderChoices = {
  readiness: {},
  availableModels: { CURSOR: [{ value: 'model-cursor', label: 'Grok Build Model' }] },
  refreshing: false,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('publishes models as warming finishes and stops polling', async () => {
  vi.useFakeTimers()
  const fetchChoices = vi.fn().mockResolvedValueOnce(Response.json(cold)).mockResolvedValueOnce(Response.json(warm))
  vi.stubGlobal('fetch', fetchChoices)
  const view = renderHook(() => useJourneyProviderChoices(cold, scope))

  expect(view.result.current).toBe(cold)
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(fetchChoices).toHaveBeenCalledWith(
    '/api/quality-journeys/provider-choices?project=project-a&returnTo=%2Fquality-journeys%2Fnew%3Fproject%3Dproject-a',
    expect.objectContaining({ cache: 'no-store' }),
  )
  await act(() => vi.advanceTimersByTimeAsync(2_000))
  expect(view.result.current).toEqual(warm)
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(fetchChoices).toHaveBeenCalledTimes(2)
})

it('makes no request for a warm initial snapshot and cancels old-scope polling', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<Response>()
  const fetchChoices = vi.fn().mockReturnValue(pending.promise)
  vi.stubGlobal('fetch', fetchChoices)
  const view = renderHook(({ initial, targetProjectId }) => useJourneyProviderChoices(initial, { targetProjectId }), {
    initialProps: { initial: cold, targetProjectId: scope.targetProjectId },
  })
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  const response = Response.json(warm)
  const read = vi.spyOn(response, 'text')
  view.rerender({ initial: { ...warm, availableModels: {} }, targetProjectId: 'project-b' })
  await act(async () => {
    pending.resolve(response)
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(read).not.toHaveBeenCalled()
  expect(view.result.current?.availableModels).toEqual({})
  expect(fetchChoices).toHaveBeenCalledTimes(1)
})

it('ignores a late body when returning to the same project during a refresh', async () => {
  vi.useFakeTimers()
  const body = Promise.withResolvers<string>()
  const text = vi.fn(() => body.promise)
  const fetchChoices = vi.fn().mockResolvedValue({ ok: true, text })
  vi.stubGlobal('fetch', fetchChoices)
  const view = renderHook(
    (targetProjectId: string) => useJourneyProviderChoices(warm, { targetProjectId }, { keepFresh: true }),
    {
      initialProps: scope.targetProjectId,
    },
  )
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(text).toHaveBeenCalledOnce()
  view.rerender('project-b')
  view.rerender(scope.targetProjectId)
  await act(async () => body.resolve(JSON.stringify(cold)))
  expect(view.result.current).toBe(warm)
  expect(vi.getTimerCount()).toBe(1)
})

it('leaves a pending refresh to settle quietly on unmount without restarting the timer', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<Response>()
  const aborted = vi.fn()
  const fetchChoices = vi.fn((_url: string, init: RequestInit) => {
    init.signal?.addEventListener('abort', aborted)
    return pending.promise
  })
  vi.stubGlobal('fetch', fetchChoices)
  const view = renderHook(() => useJourneyProviderChoices(warm, scope, { keepFresh: true }))
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  view.unmount()
  expect(aborted).not.toHaveBeenCalled()
  await act(async () => {
    pending.reject(new DOMException('signal is aborted without reason', 'AbortError'))
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(fetchChoices).toHaveBeenCalledTimes(1)
})

it('updates a warm composer through disconnect and reconnect, including a changed catalog', async () => {
  vi.useFakeTimers()
  const disconnected: JourneyProviderChoices = {
    readiness: {
      CURSOR: {
        provider: 'CURSOR',
        ready: false,
        state: 'sign_in',
        reason: 'Grok Build needs your sign-in.',
        actionLabel: 'Sign in to Grok Build',
        settingsHref: '/settings/agent-setup?provider=CURSOR',
      },
    },
    availableModels: {},
    refreshing: false,
  }
  const reconnected: JourneyProviderChoices = {
    readiness: {
      CURSOR: { provider: 'CURSOR', ready: true, state: 'ready', reason: null, actionLabel: null, settingsHref: '' },
    },
    availableModels: { CURSOR: [{ value: 'updated-model', label: 'Updated Model' }] },
    refreshing: false,
  }
  const fetchChoices = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(disconnected))
    .mockResolvedValueOnce(Response.json(reconnected))
    .mockResolvedValueOnce(Response.json(reconnected))
  vi.stubGlobal('fetch', fetchChoices)
  const view = renderHook(() => useJourneyProviderChoices(warm, scope, { keepFresh: true }))

  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(view.result.current).toBe(warm)
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(view.result.current).toEqual(disconnected)
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(view.result.current).toEqual(reconnected)
  const latest = view.result.current
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(view.result.current).toBe(latest)
  expect(fetchChoices).toHaveBeenCalledTimes(4)
})

it('pauses while hidden and checks immediately without overlapping requests when the tab returns', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  try {
    const pending = Promise.withResolvers<Response>()
    const fetchChoices = vi.fn().mockReturnValue(pending.promise)
    vi.stubGlobal('fetch', fetchChoices)
    const view = renderHook(() => useJourneyProviderChoices(warm, scope, { keepFresh: true }))
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(fetchChoices).not.toHaveBeenCalled()

    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    expect(fetchChoices).toHaveBeenCalledTimes(1)

    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await act(async () => pending.resolve(Response.json(warm)))
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(fetchChoices).toHaveBeenCalledTimes(1)
    view.unmount()
    window.dispatchEvent(new Event('focus'))
    expect(fetchChoices).toHaveBeenCalledTimes(1)
  } finally {
    hidden.mockRestore()
  }
})
