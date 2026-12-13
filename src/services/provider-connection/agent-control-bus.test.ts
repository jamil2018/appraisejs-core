import { expect, it, vi } from 'vitest'
import { dispatchAgentTurn, reserveAgentTurn } from './agent-control-bus'

it.each(['chat', 'journey', 'lookup', 'stage-review', 'stage-proposal'] as const)(
  'fences concurrent %s work through cleanup, drops late results and isolates projects',
  async kind => {
    const stop = new AbortController()
    const turn = { kind, project: 'a', conversation: 'same', generation: 'first', signal: stop.signal }
    const done = Promise.withResolvers<string>()
    const send = vi.fn(async () => done.promise)
    const first = dispatchAgentTurn(turn, send)
    expect(send).toHaveBeenCalledWith(stop.signal)
    stop.abort()
    const next = { ...turn, generation: 'next', signal: new AbortController().signal }
    await expect(dispatchAgentTurn(next, send)).rejects.toThrow('already active')
    await expect(dispatchAgentTurn({ ...next, kind: kind === 'chat' ? 'lookup' : 'chat' }, send)).rejects.toThrow(
      'already active',
    )
    expect(send).toHaveBeenCalledOnce()
    await expect(dispatchAgentTurn({ ...next, project: 'b' }, async () => 42)).resolves.toBe(42)
    done.resolve('late')
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await expect(dispatchAgentTurn(next, async () => 'new')).resolves.toBe('new')
  },
)

it('rejects missing scope and cancellation before dispatch, and never retries provider errors', async () => {
  const turn = {
    kind: 'chat' as const,
    project: 'a',
    conversation: 'b',
    generation: 'c',
    signal: new AbortController().signal,
  }
  const send = vi.fn(async () => {
    throw new Error('provider failed')
  })
  await expect(dispatchAgentTurn({ ...turn, generation: '' }, send)).rejects.toThrow('Missing')
  await expect(dispatchAgentTurn({ ...turn, signal: AbortSignal.abort() }, send)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(send).not.toHaveBeenCalled()
  await expect(dispatchAgentTurn(turn, send)).rejects.toThrow('provider failed')
  expect(send).toHaveBeenCalledOnce()
})

it('makes a reservation single-use and prevents stale release from evicting a newer turn', async () => {
  const turn = { kind: 'journey' as const, project: 'p', conversation: 'j', generation: 'attempt' }
  const permit = reserveAgentTurn(turn)
  const signal = new AbortController().signal
  await permit.dispatch(signal, async () => 1)
  const next = reserveAgentTurn({ ...turn, generation: 'two' })
  permit.release()
  await expect(permit.dispatch(signal, async () => 2)).rejects.toThrow('consumed')
  expect(() => reserveAgentTurn(turn)).toThrow('already active')
  next.release()
})
