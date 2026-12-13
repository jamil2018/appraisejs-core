import { afterEach, expect, it, vi } from 'vitest'
import { createChatReadiness } from './chat-readiness'

function fixture() {
  vi.useFakeTimers()
  const deps = {
    refresh: vi.fn(async () => true),
    prepareClaude: vi.fn(async () => {}),
    releaseClaude: vi.fn(),
    cursorPresence: vi.fn(async () => {}),
    prepareCursor: vi.fn<(project: string, model: string, other?: string) => Promise<boolean>>(async () => true),
  }
  return { deps, ...createChatReadiness(deps) }
}
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})
it('shares a minute refresh across tabs, expires missing heartbeats and stops idle work', async () => {
  const { deps, presence } = fixture()
  await presence('a', 'open')
  await presence('b', 'open')
  await vi.advanceTimersByTimeAsync(20_000)
  await presence('b', 'resume')
  await presence('a', 'close')
  expect(deps.refresh).toHaveBeenCalledOnce()
  expect(deps.releaseClaude).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(40_000)
  expect(deps.prepareClaude).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(180_000)
  expect(deps.releaseClaude).toHaveBeenCalledOnce()
  expect(deps.refresh).toHaveBeenCalledTimes(2)
})
it('never stages after closure or a disconnected observation', async () => {
  const { deps, presence } = fixture()
  const pending = Promise.withResolvers<boolean>()
  deps.refresh.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(false)
  await presence('a', 'open')
  await presence('a', 'close')
  pending.resolve(true)
  await presence('b', 'open')
  await vi.advanceTimersByTimeAsync(0)
  expect(deps.prepareClaude).not.toHaveBeenCalled()
  expect(deps.releaseClaude).toHaveBeenCalledTimes(2)
})
it('prepares only the latest requested pair while an earlier selection is in flight', async () => {
  const { deps, presence, select } = fixture()
  const pending = Promise.withResolvers<boolean>()
  deps.prepareCursor.mockReturnValueOnce(pending.promise)
  const choice = {
    provider: 'CURSOR' as const,
    model: 'auto',
    routing: { autoRoute: true, delegate: false, secondaryModel: 'fast', maxWorkers: 1 as const },
  }
  select('p', choice)
  expect(deps.prepareCursor).not.toHaveBeenCalled()
  await presence('a', 'open')
  select('p', choice)
  select('p', { ...choice, model: 'transient' })
  select('p', { ...choice, model: 'final' })
  expect(deps.prepareCursor).toHaveBeenCalledOnce()
  pending.resolve(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(deps.prepareCursor.mock.calls).toEqual([
    ['p', 'auto', 'fast'],
    ['p', 'final', 'fast'],
  ])
})
