import { afterEach, expect, it, vi } from 'vitest'
import {
  ClaudeWorkerPrototype,
  type ClaudeWorker,
  type ClaudeWorkerAttestation,
  type ClaudeWorkerScope,
} from '../../../tasks/agent-runtime/claude-worker-prototype'

const scope: ClaudeWorkerScope = {
  project: 'project',
  conversation: 'conversation',
  workspace: 'workspace',
  account: 'opaque-account',
  revision: 'revision',
  runtime: 'signed-runtime',
  profile: 'private-profile',
  model: 'opus',
  policy: 'no-tools',
}
const identity: ClaudeWorkerAttestation = {
  ...scope,
  workerId: 'worker-one',
}

function fixture() {
  const worker: ClaudeWorker = {
    attest: vi.fn(async () => identity),
    send: vi.fn(async (prompt, onText) => {
      onText(prompt)
      return prompt
    }),
    cancel: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  }
  return worker
}

afterEach(() => vi.useRealTimers())

it('reuses one scoped worker but attests that same worker before every send', async () => {
  const worker = fixture()
  const open = vi.fn(async () => worker)
  const pool = new ClaudeWorkerPrototype(open)
  const text = vi.fn()
  expect(await pool.send(scope, 'first', text)).toBe('first')
  expect(await pool.send(scope, 'second', text)).toBe('second')
  expect(open).toHaveBeenCalledOnce()
  expect(worker.attest).toHaveBeenCalledTimes(2)
  expect(worker.send).toHaveBeenCalledTimes(2)
  expect(text.mock.calls).toEqual([['first'], ['second']])
  await pool.invalidate(() => true)
})

it.each(Object.keys(identity) as (keyof ClaudeWorkerAttestation)[])(
  'fails closed when same-worker %s attestation is absent',
  async field => {
    const worker = fixture()
    worker.attest = vi.fn(async () => ({ ...identity, [field]: undefined }))
    const pool = new ClaudeWorkerPrototype(async () => worker)
    await expect(pool.send(scope, 'prompt', vi.fn())).rejects.toThrow('identity')
    expect(worker.send).not.toHaveBeenCalled()
    expect(worker.close).toHaveBeenCalledOnce()
  },
)

it.each(Object.keys(scope) as (keyof ClaudeWorkerScope)[])(
  'rejects mismatched worker %s before dispatch',
  async field => {
    const worker = fixture()
    worker.attest = vi.fn(async () => ({ ...identity, [field]: 'other' }))
    const pool = new ClaudeWorkerPrototype(async () => worker)
    await expect(pool.send(scope, 'prompt', vi.fn())).rejects.toThrow('identity')
    expect(worker.send).not.toHaveBeenCalled()
    expect(worker.close).toHaveBeenCalledOnce()
  },
)

it('rejects identity drift before the next prompt and never replays that prompt', async () => {
  const worker = fixture()
  worker.attest = vi
    .fn()
    .mockResolvedValueOnce(identity)
    .mockResolvedValueOnce({ ...identity, workerId: 'replacement' })
  const pool = new ClaudeWorkerPrototype(async () => worker)
  await pool.send(scope, 'first', vi.fn())
  await expect(pool.send(scope, 'second', vi.fn())).rejects.toThrow('identity')
  expect(worker.send).toHaveBeenCalledOnce()
  expect(worker.close).toHaveBeenCalledOnce()
})

it.each(Object.keys(scope).filter(key => key !== 'conversation') as (keyof ClaudeWorkerScope)[])(
  'retires the prior worker when %s changes',
  async field => {
    const first = fixture()
    const second = fixture()
    second.attest = vi.fn(async () => ({ ...identity, [field]: 'changed' }))
    const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const pool = new ClaudeWorkerPrototype(open)
    await pool.send(scope, 'first', vi.fn())
    const next = { ...scope, [field]: 'changed' }
    await expect(pool.send(next, 'second', vi.fn())).resolves.toBe('second')
    expect(first.close).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledTimes(2)
    await pool.invalidate(() => true)
  },
)

it('fences late text after invalidation and allows no overlapping turn', async () => {
  const worker = fixture()
  const pending = Promise.withResolvers<string>()
  let late: ((text: string) => void) | undefined
  worker.send = vi.fn(async (_prompt, onText) => {
    late = onText
    return pending.promise
  })
  const pool = new ClaudeWorkerPrototype(async () => worker)
  const text = vi.fn()
  const first = pool.send(scope, 'first', text)
  await vi.waitFor(() => expect(worker.send).toHaveBeenCalledOnce())
  await expect(pool.send(scope, 'overlap', text)).rejects.toThrow('busy')
  await pool.invalidate(() => true)
  late?.('ignored')
  pending.resolve('stale result')
  await expect(first).rejects.toThrow('retired')
  expect(text).not.toHaveBeenCalled()
})

it('waits for old worker custody to close before opening a changed scope', async () => {
  const first = fixture()
  const second = fixture()
  second.attest = vi.fn(async () => ({ ...identity, model: 'sonnet' }))
  const closed = Promise.withResolvers<void>()
  first.close = vi.fn(() => closed.promise)
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const pool = new ClaudeWorkerPrototype(open)
  await pool.send(scope, 'first', vi.fn())
  const changed = { ...scope, model: 'sonnet' }
  const next = pool.send(changed, 'second', vi.fn())
  await vi.waitFor(() => expect(first.close).toHaveBeenCalledOnce())
  expect(open).toHaveBeenCalledOnce()
  closed.resolve()
  await expect(next).resolves.toBe('second')
  expect(open).toHaveBeenCalledTimes(2)
  await pool.invalidate(() => true)
})

it('releases capacity after open fails without a worker to close', async () => {
  const worker = fixture()
  const open = vi.fn().mockRejectedValueOnce(new Error('open failed')).mockResolvedValueOnce(worker)
  const pool = new ClaudeWorkerPrototype(open, 1)
  await expect(pool.send(scope, 'first', vi.fn())).rejects.toThrow('open failed')
  await expect(pool.send(scope, 'second', vi.fn())).resolves.toBe('second')
  expect(open).toHaveBeenCalledTimes(2)
  await pool.invalidate(() => true)
})

it('awaits cancellation before closing and blocks a replacement during teardown', async () => {
  const first = fixture()
  const second = fixture()
  second.attest = vi.fn(async () => ({ ...identity, model: 'sonnet' }))
  const pending = Promise.withResolvers<string>()
  const cancelled = Promise.withResolvers<void>()
  first.send = vi.fn(async () => pending.promise)
  first.cancel = vi.fn(() => cancelled.promise)
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const pool = new ClaudeWorkerPrototype(open)
  const old = pool.send(scope, 'old', vi.fn())
  const oldResult = expect(old).rejects.toThrow('retired')
  await vi.waitFor(() => expect(first.send).toHaveBeenCalledOnce())
  const next = pool.send({ ...scope, model: 'sonnet' }, 'new', vi.fn())
  await vi.waitFor(() => expect(first.cancel).toHaveBeenCalledOnce())
  expect(first.close).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledOnce()
  cancelled.resolve()
  await vi.waitFor(() => expect(first.close).toHaveBeenCalledOnce())
  pending.resolve('stale')
  await oldResult
  await expect(next).resolves.toBe('new')
  expect(open).toHaveBeenCalledTimes(2)
  await pool.invalidate(() => true)
})

it('fences a stale attestation when another request replaces its worker', async () => {
  const first = fixture()
  const second = fixture()
  second.attest = vi.fn(async () => ({ ...identity, model: 'sonnet' }))
  const checked = Promise.withResolvers<ClaudeWorkerAttestation>()
  first.attest = vi.fn(() => checked.promise)
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const pool = new ClaudeWorkerPrototype(open)
  const old = pool.send(scope, 'old', vi.fn())
  const oldResult = expect(old).rejects.toThrow('retired')
  await vi.waitFor(() => expect(first.attest).toHaveBeenCalledOnce())
  const next = pool.send({ ...scope, model: 'sonnet' }, 'new', vi.fn())
  await vi.waitFor(() => expect(first.close).toHaveBeenCalledOnce())
  checked.resolve(identity)
  await oldResult
  await expect(next).resolves.toBe('new')
  expect(first.send).not.toHaveBeenCalled()
  await pool.invalidate(() => true)
})

it('snapshots the caller scope before opening and attesting', async () => {
  const worker = fixture()
  const callerScope = { ...scope }
  const open = vi.fn(async (received: ClaudeWorkerScope) => {
    expect(received).toEqual(scope)
    return worker
  })
  const pool = new ClaudeWorkerPrototype(open)
  const result = pool.send(callerScope, 'first', vi.fn())
  callerScope.account = 'changed-account'
  callerScope.model = 'changed-model'
  await expect(result).resolves.toBe('first')
  expect(open).toHaveBeenCalledWith(scope)
  await pool.invalidate(() => true)
})

it('cancels and retires on abort, suppressing late callbacks', async () => {
  const worker = fixture()
  const pending = Promise.withResolvers<string>()
  let late: ((text: string) => void) | undefined
  worker.send = vi.fn(async (_prompt, onText) => {
    late = onText
    return pending.promise
  })
  const pool = new ClaudeWorkerPrototype(async () => worker)
  const abort = new AbortController()
  const text = vi.fn()
  const first = pool.send(scope, 'first', text, abort.signal)
  await vi.waitFor(() => expect(worker.send).toHaveBeenCalledOnce())
  abort.abort()
  late?.('ignored')
  pending.resolve('stale result')
  await expect(first).rejects.toThrow('retired')
  expect(worker.cancel).toHaveBeenCalledOnce()
  expect(worker.close).toHaveBeenCalledOnce()
  expect(text).not.toHaveBeenCalled()
})

it('expires an idle worker and preserves a busy worker', async () => {
  vi.useFakeTimers()
  const first = fixture()
  const second = fixture()
  const pending = Promise.withResolvers<string>()
  second.send = vi.fn(async () => pending.promise)
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const pool = new ClaudeWorkerPrototype(open, 1, 100)
  await pool.send(scope, 'first', vi.fn())
  await vi.advanceTimersByTimeAsync(101)
  expect(first.close).toHaveBeenCalledOnce()
  const busy = pool.send(scope, 'second', vi.fn())
  await vi.advanceTimersByTimeAsync(101)
  expect(second.close).not.toHaveBeenCalled()
  pending.resolve('second')
  await expect(busy).resolves.toBe('second')
  await vi.advanceTimersByTimeAsync(101)
  expect(second.close).toHaveBeenCalledOnce()
})
