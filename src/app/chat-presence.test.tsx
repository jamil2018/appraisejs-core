// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatPresence } from './chat-presence'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('renews presence, signals network recovery, and stops after pagehide until restored', () => {
  vi.useFakeTimers()
  const send = vi
    .fn<(url: string, options: RequestInit) => Promise<Response>>()
    .mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', send)
  const view = render(<ChatPresence />)
  vi.advanceTimersByTime(20_000)
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('pagehide'))
  vi.advanceTimersByTime(120_000)
  expect(send).toHaveBeenCalledTimes(4)
  window.dispatchEvent(new Event('pageshow'))
  view.unmount()
  vi.advanceTimersByTime(20_000)
  const events = send.mock.calls.map(([, options]) => new Headers(options.headers))
  expect(events.map(h => h.get('X-Appraise-Presence'))).toEqual(['open', 'open', 'resume', 'close', 'resume', 'close'])
  expect(events[0].get('X-Appraise-Tab')).not.toEqual(events[4].get('X-Appraise-Tab'))
  expect(send.mock.calls[3][1].keepalive).toBe(true)
})
