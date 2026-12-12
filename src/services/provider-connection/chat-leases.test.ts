import { expect, it, vi } from 'vitest'
import { ChatLeases, type TextAgent } from './chat-leases'

const scope = {
  project: 'one',
  conversation: 'first',
  workspace: 'a',
  provider: 'fake',
  account: 'alpha',
  revision: '1',
  runtime: '1',
  model: 'fixture',
  policy: 'deny',
}
function mockAgent(): TextAgent {
  return { send: vi.fn(), cancel: vi.fn(), close: vi.fn(async () => {}) }
}

it('coalesces acquisition, enforces capacity and expires only idle workers', async () => {
  vi.useFakeTimers()
  try {
    const pool = new ChatLeases(1)
    const agent = mockAgent()
    const open = vi.fn(async () => agent)
    const [a, b] = await Promise.all([pool.acquire(scope, open), pool.acquire(scope, open)])
    expect(open).toHaveBeenCalledOnce()
    const lease = a.claim('first')
    expect(() => b.claim('duplicate')).toThrow('busy')
    await expect(pool.acquire({ ...scope, conversation: 'second' }, open)).rejects.toThrow('capacity')
    await vi.advanceTimersByTimeAsync(121000)
    expect(agent.close).not.toHaveBeenCalled()
    await lease.release(true)
    await vi.advanceTimersByTimeAsync(120000)
    expect(agent.close).toHaveBeenCalledOnce()
    expect(() => b.claim('stale')).toThrow()
    await pool.acquire({ ...scope, conversation: 'second' }, open)
    await pool.invalidate(() => true)
    expect(agent.close).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it.each(Object.keys(scope).filter(k => k !== 'conversation'))(
  'retires an incompatible %s binding before reuse',
  async key => {
    const pool = new ChatLeases()
    const agent = mockAgent()
    const lease = (await pool.acquire(scope, async () => agent)).claim('old')
    await pool.acquire({ ...scope, [key]: 'changed' }, async () => {
      expect(agent.close).toHaveBeenCalledOnce()
      return mockAgent()
    })
    expect(lease.signal.aborted).toBe(true)
    await pool.invalidate(() => true)
  },
)

it('fences a pending open on sign-out and releases its private resources', async () => {
  const pool = new ChatLeases()
  const gate = Promise.withResolvers<TextAgent>()
  const pending = pool.acquire(scope, () => gate.promise)
  const signout = pool.invalidate(s => s.account === scope.account)
  const agent = mockAgent()
  gate.resolve(agent)
  await expect(pending).rejects.toThrow()
  await signout
  expect(agent.close).toHaveBeenCalledOnce()
})
