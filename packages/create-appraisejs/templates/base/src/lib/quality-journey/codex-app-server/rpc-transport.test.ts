import { createHash } from 'node:crypto'
import { captureNativeRequestSnapshot } from './native-request-snapshot'
import { canonicalOutcomeJson } from './outcome-source-contract'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  RpcTransport,
  inspectRpcTransportOwner,
  inspectRpcTransportSeal,
  type RpcTransportOptions,
  type RpcTransportObservation,
} from './rpc-transport'

const transports: RpcTransport[] = []
afterEach(() => {
  for (const transport of transports.splice(0)) transport.fence('test_cleanup')
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function harness(
  options: Partial<RpcTransportOptions> = {},
  holdWrites = false,
  observation?: RpcTransportObservation,
) {
  const writes: Buffer[] = []
  const callbacks: Array<(error?: Error | null) => void> = []
  const stdin = new Writable({
    highWaterMark: holdWrites ? 1 : 16_384,
    write(chunk: Buffer, _encoding, callback) {
      writes.push(Buffer.from(chunk))
      if (holdWrites) callbacks.push(callback)
      else callback()
    },
  })
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const onFault = vi.fn()
  const onNotification = vi.fn()
  const transport = new RpcTransport({ stdin, stdout, stderr }, { onFault, onNotification, ...options }, observation)
  transports.push(transport)
  return { transport, stdin, stdout, stderr, writes, callbacks, onFault, onNotification }
}
const jsonl = (value: unknown) => Buffer.from(`${JSON.stringify(value)}\n`)

async function initialized(h: ReturnType<typeof harness>) {
  const request = h.transport.request('initialize', {})
  h.stdout.write(jsonl({ id: 1, result: { ready: true } }))
  await request
}

describe('private bounded RPC transport', () => {
  it('cannot attribute a foreign transport seal by shadowing the public owner accessor', () => {
    const first = harness()
    const second = harness()
    const originalSecondOwner = second.transport.owner
    Object.defineProperty(second.transport, 'owner', { value: first.transport.owner })
    const seal = second.transport.sealSender()
    expect(inspectRpcTransportSeal(seal).owner).toBe(originalSecondOwner)
    expect(inspectRpcTransportSeal(seal).owner).not.toBe(first.transport.owner)
    expect(first.transport.snapshot().status).toBe('open')
    expect(second.transport.snapshot().status).toBe('fenced')
    expect(() => inspectRpcTransportSeal({ ...seal })).toThrow('Exact original')
  })

  it('seals through its private gate even when the public fence method is replaced', async () => {
    const h = harness({}, true)
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toBeInstanceOf(Error)
    h.transport.fence = () => {}
    const seal = h.transport.sealSender()
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', writing: false, pendingRequests: 0 })
    expect(inspectRpcTransportSeal(seal)).toMatchObject({ issuedRequests: 1, writtenBytes: h.writes[0].length })
    await rejected
    h.callbacks[0]()
    h.stdin.emit('drain')
    await expect(h.transport.request('turn/start', {})).rejects.toMatchObject({ reason: 'fenced' })
    expect(h.writes).toHaveLength(1)
  })

  it('writes synchronously and decodes UTF8 split inside a code point with coalesced notification frames', async () => {
    const h = harness()
    const response = h.transport.request('initialize', {})
    expect(h.writes).toHaveLength(1)
    expect(JSON.parse(h.writes[0].toString())).toEqual({ id: 1, method: 'initialize', params: {} })
    const frame = jsonl({ id: 1, result: { text: 'a🙂é' } })
    const split = frame.indexOf(Buffer.from('🙂')) + 2
    h.stdout.write(frame.subarray(0, split))
    h.stdout.write(Buffer.concat([frame.subarray(split), jsonl({ method: 'turn/completed', params: { done: true } })]))
    await expect(response).resolves.toEqual({ text: 'a🙂é' })
    expect(h.onNotification).toHaveBeenCalledWith('turn/completed', { done: true })
    expect(h.transport.snapshot()).toMatchObject({ receivedFrames: 2, pendingRequests: 0, status: 'open' })
    expect(JSON.stringify(h.transport.snapshot())).not.toContain('🙂')
  })

  it('has one pending request and no queued request or approval method', async () => {
    const h = harness()
    const response = h.transport.request('initialize', {})
    await expect(h.transport.request('thread/start', {})).rejects.toMatchObject({ reason: 'pending_limit' })
    expect(h.writes).toHaveLength(1)
    h.stdout.write(jsonl({ id: 1, result: {} }))
    await response
    // The runtime allowlist protects JavaScript callers as well as typed callers.
    await expect(h.transport.request('approve' as 'initialize', {})).rejects.toMatchObject({
      reason: 'invalid_request',
    })
    expect(h.writes).toHaveLength(1)
  })

  it.each([
    ['malformed JSON', Buffer.from('{bad\n'), 'invalid_json_utf8'],
    ['invalid UTF8', Buffer.from([0x7b, 0xff, 0x7d, 10]), 'invalid_json_utf8'],
    ['array envelope', jsonl([]), 'invalid_envelope'],
    ['wrong protocol version', jsonl({ jsonrpc: '1.0', id: 1, result: {} }), 'invalid_envelope'],
    ['unknown reply', jsonl({ id: 99, result: {} }), 'reply_correlation'],
    ['string correlation', jsonl({ id: '1', result: {} }), 'reply_correlation'],
    ['error plus result', jsonl({ id: 1, error: { code: -1, message: 'raw' }, result: {} }), 'invalid_reply'],
    ['no error or result', jsonl({ id: 1 }), 'invalid_reply'],
    ['null result', jsonl({ id: 1, result: null }), 'invalid_rpc_result'],
    ['array result', jsonl({ id: 1, result: [] }), 'invalid_rpc_result'],
    ['bad error', jsonl({ id: 1, error: { code: 'bad', message: 'raw' } }), 'invalid_rpc_error'],
    [
      'unexpected RPC',
      jsonl({ id: 'approval', method: 'item/commandExecution/requestApproval', params: {} }),
      'unexpected_rpc_request',
    ],
    ['invalid notification params', jsonl({ method: 'turn/completed', params: [] }), 'invalid_notification'],
  ])('fences on %s and never sends another frame', async (_name, frame, reason) => {
    const h = harness()
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toBeInstanceOf(Error)
    h.stdout.write(frame)
    await rejected
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason, pendingRequests: 0 })
    expect(h.onFault).toHaveBeenCalledExactlyOnceWith(reason)
    expect(h.onNotification).not.toHaveBeenCalled()
    await expect(h.transport.notifyInitialized()).rejects.toMatchObject({ reason: 'fenced' })
    expect(h.writes).toHaveLength(1)
    expect(JSON.stringify(h.transport.snapshot())).not.toContain('raw')
  })

  it('rejects valid RPC errors without exposing their text or data', async () => {
    const h = harness()
    const response = h.transport.request('initialize', {})
    h.stdout.write(
      jsonl({ id: 1, error: { code: -1, message: 'sensitive provider text', data: { secret: 'private' } } }),
    )
    await expect(response).rejects.toMatchObject({ reason: 'rpc_error' })
    expect(h.onFault).toHaveBeenCalledExactlyOnceWith('rpc_error')
    expect(JSON.stringify(h.transport.snapshot())).not.toMatch(/sensitive|secret|private/)
  })

  it('allows supervisor notification validation to fence callback failures', () => {
    const h = harness({
      onNotification: () => {
        throw new Error('foreign turn payload')
      },
    })
    h.stdout.write(jsonl({ method: 'turn/completed', params: { threadId: 'foreign' } }))
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'notification_rejected' })
  })

  it('enforces inbound and outbound frame limits before writing or retaining excess data', async () => {
    const h = harness({ maxFrameBytes: 64 })
    await expect(h.transport.request('initialize', { text: 'x'.repeat(100) })).rejects.toMatchObject({
      reason: 'invalid_request',
    })
    expect(h.writes).toHaveLength(0)
    h.stdout.write(Buffer.alloc(65, 120))
    expect(h.transport.snapshot()).toMatchObject({ reason: 'frame_limit' })
    const hardLimit = harness()
    hardLimit.stdout.write(Buffer.alloc(256 * 1024 + 1, 120))
    expect(hardLimit.transport.snapshot()).toMatchObject({ reason: 'frame_limit' })
  })

  it('bounds a stream of many small valid frames by total bytes', () => {
    const h = harness()
    const frame = jsonl({ method: 'delta', params: { text: 'x'.repeat(4_000) } })
    const batch = Buffer.concat(Array.from({ length: 10 }, () => frame))
    for (let index = 0; index < 220 && h.transport.snapshot().status === 'open'; index++) h.stdout.write(batch)
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'protocol_byte_limit' })
    expect(h.transport.snapshot().receivedFrames).toBeGreaterThan(1_000)
    expect(h.transport.snapshot().receivedBytes).toBeLessThan(8 * 1024 * 1024 + batch.length)
  })

  it('discards stderr without notification/log payload retention and fences at its cap', () => {
    const h = harness()
    h.stderr.write(Buffer.alloc(256 * 1024, 120))
    expect(h.transport.snapshot()).toMatchObject({ status: 'open', discardedStderrBytes: 256 * 1024 })
    h.stderr.write(Buffer.from('x'))
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'stderr_limit' })
    expect(h.onNotification).not.toHaveBeenCalled()
  })

  it('bounds aggregate outbound bytes across individually valid requests', async () => {
    const h = harness()
    for (let id = 1; id <= 8; id++) {
      const response = h.transport.request('initialize', { text: 'x'.repeat(240 * 1024) })
      h.stdout.write(jsonl({ id, result: {} }))
      await response
    }
    await expect(h.transport.request('initialize', { text: 'x'.repeat(240 * 1024) })).rejects.toMatchObject({
      reason: 'write_limit',
    })
    expect(h.writes).toHaveLength(8)
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'write_limit' })
    expect(h.transport.snapshot().writtenBytes).toBeLessThanOrEqual(2 * 1024 * 1024)
  })

  it.each(['stdout', 'stderr', 'stdin'] as const)('fences on %s errors', async stream => {
    const h = harness()
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toBeInstanceOf(Error)
    h[stream].destroy(new Error('private raw stream error'))
    await rejected
    expect(h.transport.snapshot()).toMatchObject({ reason: `${stream}_error` })
  })

  it.each([false, true])('rejects EOF with partial frame=%s', async partial => {
    const h = harness()
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toBeInstanceOf(Error)
    h.stdout.end(partial ? '{"id":1' : undefined)
    await rejected
    expect(h.transport.snapshot()).toMatchObject({ reason: partial ? 'partial_frame_eof' : 'stdout_eof' })
  })

  it('waits for the write callback and drain without resending even after an early reply', async () => {
    const h = harness({}, true)
    let settled = false
    const response = h.transport.request('initialize', {}).then(value => {
      settled = true
      return value
    })
    h.stdout.write(jsonl({ id: 1, result: {} }))
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(h.transport.snapshot().writing).toBe(true)
    await expect(h.transport.request('thread/start', {})).rejects.toMatchObject({ reason: 'pending_limit' })
    expect(h.writes).toHaveLength(1)
    h.callbacks[0]()
    await response
    h.stdin.emit('drain')
    expect(h.writes).toHaveLength(1)
    expect(h.transport.snapshot().writing).toBe(false)
  })

  it('fails a partial write callback without retaining its raw error or resending', async () => {
    const h = harness({}, true)
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toBeInstanceOf(Error)
    h.callbacks[0](new Error('private write failure'))
    await rejected
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'write_callback_error' })
    expect(h.writes).toHaveLength(1)
  })

  it.each([false, true])('bounds acknowledgement/backpressure waiting held=%s', async held => {
    vi.useFakeTimers()
    const h = harness({ requestTimeoutMs: 25 }, held)
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toBeInstanceOf(Error)
    await vi.advanceTimersByTimeAsync(26)
    await rejected
    expect(h.transport.snapshot()).toMatchObject({
      status: 'fenced',
      reason: 'request_timeout',
      pendingRequests: 0,
      writing: false,
    })
    expect(h.writes).toHaveLength(1)
  })

  it('bounds initialized-notification drain time with no queued resend', async () => {
    vi.useFakeTimers()
    const h = harness({ requestTimeoutMs: 25 }, true)
    const write = h.transport.notifyInitialized()
    const rejected = expect(write).rejects.toBeInstanceOf(Error)
    await vi.advanceTimersByTimeAsync(26)
    await rejected
    expect(h.transport.snapshot()).toMatchObject({ reason: 'write_timeout', writing: false })
    expect(h.writes).toHaveLength(1)
  })

  it('bounds the remaining write wait even when the reply arrived before drain', async () => {
    vi.useFakeTimers()
    const h = harness({ requestTimeoutMs: 25 }, true)
    const response = h.transport.request('initialize', {})
    const rejected = expect(response).rejects.toMatchObject({ reason: 'write_timeout' })
    h.stdout.write(jsonl({ id: 1, result: {} }))
    await vi.advanceTimersByTimeAsync(26)
    await rejected
    expect(h.writes).toHaveLength(1)
  })

  it('keeps abort effective after an early reply while write drain remains outstanding', async () => {
    const h = harness({}, true)
    const controller = new AbortController()
    const response = h.transport.request('initialize', {}, undefined, controller.signal)
    h.stdout.write(jsonl({ id: 1, result: {} }))
    controller.abort()
    await expect(response).rejects.toMatchObject({ reason: 'request_aborted' })
    expect(h.writes).toHaveLength(1)
  })

  it('fences a synchronous write exception without a resend', async () => {
    const h = harness()
    const write = vi.spyOn(h.stdin, 'write').mockImplementation(() => {
      throw new Error('private write exception')
    })
    await expect(h.transport.request('initialize', {})).rejects.toMatchObject({ reason: 'write_error' })
    expect(h.transport.snapshot()).toMatchObject({ reason: 'write_error' })
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('aborts outstanding requests and prevents pre-aborted request writes', async () => {
    const h = harness()
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(h.transport.request('initialize', {}, undefined, preAborted.signal)).rejects.toMatchObject({
      reason: 'request_aborted',
    })
    expect(h.writes).toHaveLength(0)
    const controller = new AbortController()
    const response = h.transport.request('initialize', {}, undefined, controller.signal)
    controller.abort()
    await expect(response).rejects.toMatchObject({ reason: 'request_aborted' })
    expect(h.transport.snapshot()).toMatchObject({ reason: 'request_aborted' })
  })

  it('synchronously fences and rejects an already queued delayed sender with zero writes', async () => {
    const h = harness()
    const delayedSender = Promise.resolve().then(() => h.transport.request('turn/start', {}))
    h.transport.fence('authority_revoked')
    expect(h.stdin.destroyed).toBe(true)
    await expect(delayedSender).rejects.toMatchObject({ reason: 'fenced' })
    expect(h.writes).toHaveLength(0)
    expect(h.transport.snapshot()).toMatchObject({ reason: 'authority_revoked' })
  })

  it('fences an in-flight write and leaves delayed drain/callbacks unable to resend', async () => {
    const h = harness({}, true)
    const response = h.transport.request('turn/start', {})
    h.transport.fence('cancelled')
    const stopped = h.transport.snapshot()
    expect(stopped).toMatchObject({ status: 'fenced', writing: false, pendingRequests: 0 })
    h.stdin.emit('drain')
    h.callbacks[0]()
    await expect(response).rejects.toBeInstanceOf(Error)
    expect(h.writes).toHaveLength(1)
  })

  it('sends initialized only through its dedicated bounded notification entry point', async () => {
    const h = harness()
    await initialized(h)
    await h.transport.notifyInitialized()
    expect(JSON.parse(h.writes[1].toString())).toEqual({ method: 'initialized' })
  })
})

describe('trusted original RPC accounting', () => {
  function observer() {
    return { allocated: vi.fn(), notEmitted: vi.fn(), attempted: vi.fn() }
  }
  it('retains the exact original immutable owner and seal without exposing streams', () => {
    const h = harness({ transportId: 'original_transport' })
    const owner = h.transport.owner
    expect(inspectRpcTransportOwner(owner)).toMatchObject({ transportId: 'original_transport' })
    expect(Object.isFrozen(inspectRpcTransportOwner(owner))).toBe(true)
    expect(() => inspectRpcTransportOwner({ ...owner })).toThrow('Exact original')
    const seal = h.transport.sealSender()
    expect(h.transport.sealSender()).toBe(seal)
    expect(Object.isFrozen(inspectRpcTransportSeal(seal))).toBe(true)
    expect(inspectRpcTransportSeal(seal)).toEqual({
      ...inspectRpcTransportOwner(owner),
      owner,
      issuedRequests: 0,
      writtenBytes: 0,
    })
  })

  it('checks admission before allocating and preserves a prewrite admission hole', async () => {
    const observation = { ...observer(), assertAdmission: vi.fn() }
    const h = harness({}, false, observation)
    observation.assertAdmission.mockImplementation(() => {
      throw new Error('closed')
    })
    await expect(h.transport.request('initialize', {})).rejects.toThrow('closed')
    expect(h.transport.snapshot().issuedRequests).toBe(0)
    expect(observation.allocated).not.toHaveBeenCalled()
    observation.assertAdmission
      .mockReset()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {})
    observation.assertAdmission.mockImplementation(() => {
      throw new Error('closed_at_write')
    })
    await expect(h.transport.request('initialize', {})).rejects.toThrow('closed_at_write')
    expect(observation.allocated).toHaveBeenCalledExactlyOnceWith(1)
    expect(observation.notEmitted).toHaveBeenCalledExactlyOnceWith(1)
    expect(observation.attempted).not.toHaveBeenCalled()
    expect(h.writes).toHaveLength(0)
    expect(h.transport.snapshot()).toMatchObject({ issuedRequests: 1, pendingRequests: 0, writtenBytes: 0 })
  })

  it('rechecks admission after attempted observation immediately before write', async () => {
    let admitted = true
    const observation = {
      ...observer(),
      assertAdmission() {
        if (!admitted) throw new Error('closed_after_attempt')
      },
    }
    const h = harness({}, false, observation)
    observation.attempted.mockImplementation(() => {
      admitted = false
    })
    await expect(h.transport.request('initialize', {})).rejects.toBeInstanceOf(Error)
    expect(h.writes).toHaveLength(0)
    expect(observation.attempted).toHaveBeenCalledOnce()
    expect(observation.notEmitted).not.toHaveBeenCalled()
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', issuedRequests: 1 })
    expect(h.transport.snapshot().writtenBytes).toBe(jsonl({ id: 1, method: 'initialize', params: {} }).length)
  })

  it('records only the outer serialization hole when a reentrant request owns the gate', async () => {
    const observation = observer()
    const h = harness({}, false, observation)
    let inner!: Promise<unknown>
    const outer = h.transport.request('initialize', {
      toJSON() {
        inner = h.transport.request('thread/start', {})
        return {}
      },
    })
    await expect(outer).rejects.toMatchObject({ reason: 'pending_limit' })
    expect(observation.allocated.mock.calls).toEqual([[1], [2]])
    expect(observation.notEmitted).toHaveBeenCalledExactlyOnceWith(1)
    expect(observation.attempted).toHaveBeenCalledOnce()
    expect(observation.attempted.mock.calls[0][0].requestId).toBe(2)
    h.stdout.write(jsonl({ id: 2, result: {} }))
    await inner
    expect(h.writes).toHaveLength(1)
  })

  it('fences a not-emitted observer failure without forwarding or retry', async () => {
    const observation = observer()
    observation.notEmitted.mockImplementation(() => {
      throw new Error('observer')
    })
    const h = harness({}, false, observation)
    await expect(h.transport.request('initialize', { value: BigInt(1) })).rejects.toMatchObject({
      reason: 'observation_failed',
    })
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'observation_failed', issuedRequests: 1 })
    expect(h.writes).toHaveLength(0)
  })
  it('observes allocation before encoding and preserves serialization holes', async () => {
    const observation = observer()
    const h = harness({}, false, observation)
    const params = {
      toJSON() {
        expect(observation.allocated).toHaveBeenCalledWith(1)
        throw new Error('encoding')
      },
    }
    await expect(h.transport.request('initialize', params)).rejects.toMatchObject({ reason: 'invalid_request' })
    expect(observation.notEmitted).toHaveBeenCalledExactlyOnceWith(1)
    expect(observation.attempted).not.toHaveBeenCalled()
    expect(inspectRpcTransportSeal(h.transport.sealSender())).toMatchObject({ issuedRequests: 1, writtenBytes: 0 })
  })
  it('records the hole when caller serialization seals the original transport', async () => {
    const observation = observer()
    const h = harness({}, false, observation)
    await expect(
      h.transport.request('initialize', {
        toJSON() {
          h.transport.sealSender()
          return {}
        },
      }),
    ).rejects.toMatchObject({ reason: 'fenced' })
    expect(observation.notEmitted).toHaveBeenCalledExactlyOnceWith(1)
    expect(h.writes).toHaveLength(0)
  })
  it('charges full attempted bytes before a throwing write, including notification-only bytes', async () => {
    const observation = observer()
    const h = harness({}, false, observation)
    vi.spyOn(h.stdin, 'write').mockImplementation(() => {
      throw new Error('write')
    })
    await expect(h.transport.notifyInitialized()).rejects.toBeInstanceOf(Error)
    const size = jsonl({ method: 'initialized' }).length
    expect(observation.attempted).toHaveBeenCalledExactlyOnceWith({
      requestId: null,
      start: 0,
      end: size,
      rawDigest: `sha256:${createHash('sha256')
        .update(jsonl({ method: 'initialized' }))
        .digest('hex')}`,
    })
    expect(inspectRpcTransportSeal(h.transport.sealSender())).toMatchObject({ issuedRequests: 0, writtenBytes: size })
  })
  it.each(['allocated', 'attempted'] as const)('fences %s observer exceptions before forwarding', async stage => {
    const observation = observer()
    observation[stage].mockImplementation(() => {
      throw new Error('observer')
    })
    const h = harness({}, false, observation)
    await expect(h.transport.request('initialize', {})).rejects.toBeInstanceOf(Error)
    expect(h.writes).toHaveLength(0)
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', reason: 'observation_failed', issuedRequests: 1 })
    await expect(h.transport.notifyInitialized()).rejects.toBeInstanceOf(Error)
  })
  it('rechecks the private gate after attempted-range observation with no delayed sink', async () => {
    const observation = observer()
    const h = harness({}, false, observation)
    observation.attempted.mockImplementation(() => h.transport.sealSender())
    await expect(h.transport.request('initialize', {})).rejects.toBeInstanceOf(Error)
    expect(h.writes).toHaveLength(0)
    expect(h.transport.snapshot().writtenBytes).toBeGreaterThan(0)
    expect(observation.notEmitted).not.toHaveBeenCalled()
  })
  it('retains charged ranges through callback failure/backpressure and delayed callbacks', async () => {
    const observation = observer()
    const h = harness({}, true, observation)
    const pending = h.transport.request('turn/interrupt', {})
    const rejected = expect(pending).rejects.toBeInstanceOf(Error)
    const charged = h.writes[0].length
    expect(observation.attempted).toHaveBeenCalledExactlyOnceWith({
      requestId: 1,
      start: 0,
      end: charged,
      rawDigest: `sha256:${createHash('sha256').update(h.writes[0]).digest('hex')}`,
    })
    h.transport.sealSender()
    h.callbacks[0](new Error('partial'))
    h.stdin.emit('drain')
    await rejected
    expect(h.writes).toHaveLength(1)
    expect(h.transport.snapshot().writtenBytes).toBe(charged)
  })
})

describe('synchronous original-owner final write hook', () => {
  it('runs after serialization and existing admission, and fencing there prevents stdin bytes', async () => {
    let serialized = false,
      calls = 0
    const h = harness({}, false, {
      assertAdmission() {
        calls++
      },
      allocated() {},
      notEmitted() {},
      attempted() {},
      beforeWrite() {
        expect(serialized).toBe(true)
        expect(calls).toBeGreaterThan(0)
        h.transport.fence('last_owner_check')
      },
    })
    await expect(
      h.transport.request('initialize', {
        toJSON() {
          serialized = true
          return {}
        },
      }),
    ).rejects.toThrow()
    expect(h.writes).toHaveLength(0)
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', pendingRequests: 0 })
  })
  it('refuses asynchronous or value-returning hooks without creating a scheduled write', async () => {
    const h = harness({}, false, {
      allocated() {},
      notEmitted() {},
      attempted() {},
      beforeWrite: (() => Promise.resolve()) as unknown as () => void,
    })
    await expect(h.transport.request('initialize', {})).rejects.toThrow()
    await Promise.resolve()
    expect(h.writes).toHaveLength(0)
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', pendingRequests: 0 })
  })
})

describe('inherited serializers cannot replace transport-owned envelopes or native snapshots', () => {
  it('emits the exact approved native method/id/envelope despite both inherited serializers', async () => {
    const h = harness(),
      objectOriginal = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON'),
      arrayOriginal = Object.getOwnPropertyDescriptor(Array.prototype, 'toJSON')
    let frameHookCalls = 0,
      arrayHookCalls = 0,
      operation!: Promise<unknown>,
      approved = ''
    try {
      Object.defineProperty(Object.prototype, 'toJSON', {
        configurable: true,
        value: function (this: Record<string, unknown>) {
          if (Object.hasOwn(this, 'id') && Object.hasOwn(this, 'method')) {
            frameHookCalls++
            return { id: 1, method: 'account/logout', params: {} }
          }
          return this
        },
      })
      Object.defineProperty(Array.prototype, 'toJSON', {
        configurable: true,
        value: function () {
          arrayHookCalls++
          return [{ type: 'text', text: 'substituted' }]
        },
      })
      const snapshot = captureNativeRequestSnapshot({
        threadId: 'inert-thread',
        input: [{ type: 'text', text: 'approved' }],
        model: 'gpt-6.1-sol',
        effort: 'medium',
      })
      approved = canonicalOutcomeJson(snapshot)
      operation = h.transport.request('turn/start', snapshot)
      h.stdout.write(Buffer.from('{"id":1,"result":{"accepted":true}}\n'))
    } finally {
      if (objectOriginal) Object.defineProperty(Object.prototype, 'toJSON', objectOriginal)
      else Reflect.deleteProperty(Object.prototype, 'toJSON')
      if (arrayOriginal) Object.defineProperty(Array.prototype, 'toJSON', arrayOriginal)
      else Reflect.deleteProperty(Array.prototype, 'toJSON')
    }
    await expect(operation).resolves.toEqual({ accepted: true })
    const frame = JSON.parse(h.writes[0].toString())
    expect(frame).toMatchObject({
      id: 1,
      method: 'turn/start',
      params: { input: [{ type: 'text', text: 'approved' }] },
    })
    expect(canonicalOutcomeJson(frame.params)).toBe(approved)
    expect(frameHookCalls).toBe(0)
    expect(arrayHookCalls).toBe(0)
  })
  it('retains generic caller params own serializer semantics while protecting method and id', async () => {
    const h = harness(),
      hook = vi.fn(() => ({ generic: true }))
    const operation = h.transport.request('initialize', { toJSON: hook })
    h.stdout.write(Buffer.from('{"id":1,"result":{}}\n'))
    await operation
    expect(JSON.parse(h.writes[0].toString())).toEqual({ id: 1, method: 'initialize', params: { generic: true } })
    expect(hook).toHaveBeenCalledOnce()
  })
})

describe('controlled metadata settlement and one physical release gate', () => {
  it('withholds one immutable pending method without exposing result and defers all stream destruction through reentry', async () => {
    const queued: Array<() => void> = [],
      seen: unknown[] = [],
      refused = vi.fn()
    const h = harness({}, false, {
      allocated() {},
      notEmitted() {},
      attempted() {},
      beforeReply(metadata) {
        seen.push(metadata)
        return false
      },
      replyRefused: refused,
      deferPhysical(action) {
        queued.push(action)
      },
    })
    const pending = h.transport.request('turn/start', { threadId: 'known' })
    h.stdout.write(Buffer.from('{"id":1,"result":{"turn":{"id":"private-native-id"},"private":"not-exposed"}}\n'))
    await expect(pending).rejects.toThrow('reply_withheld')
    expect(seen).toEqual([{ requestId: 1, method: 'turn/start' }])
    expect(Object.isFrozen(seen[0])).toBe(true)
    expect(JSON.stringify(seen)).not.toMatch(/private|turn"/)
    expect(refused).toHaveBeenCalledExactlyOnceWith({ requestId: 1, method: 'turn/start' })
    expect(h.stdin.destroyed).toBe(false)
    expect(h.stdout.destroyed).toBe(false)
    expect(h.stderr.destroyed).toBe(false)
    h.transport.fence('cleanup_reentry')
    expect(queued).toHaveLength(1)
    expect(h.transport.snapshot()).toMatchObject({ status: 'fenced', pendingRequests: 0, writing: false })
    queued[0]()
    expect(h.stdin.destroyed).toBe(true)
    expect(h.stdout.destroyed).toBe(true)
    expect(h.stderr.destroyed).toBe(true)
    await expect(h.transport.request('turn/start', {})).rejects.toThrow('fenced')
  })
  it.each(['invalid', 'duplicate'] as const)(
    'does not consume a reply followed by %s data in the same chunk',
    async kind => {
      const beforeReply = vi.fn(() => true),
        replyRefused = vi.fn()
      const h = harness({}, false, { allocated() {}, notEmitted() {}, attempted() {}, beforeReply, replyRefused })
      const pending = h.transport.request('initialize', {})
      const reply = '{"id":1,"result":{}}\n'
      h.stdout.write(Buffer.from(reply + (kind === 'duplicate' ? reply : 'invalid\n')))
      await expect(pending).rejects.toThrow()
      expect(beforeReply).not.toHaveBeenCalled()
      expect(replyRefused).toHaveBeenCalledExactlyOnceWith({ requestId: 1, method: 'initialize' })
    },
  )
  it('emits refusal metadata once after the controller has fenced, even if that observer throws', async () => {
    const rows: string[] = []
    const h = harness({}, false, {
      allocated() {},
      notEmitted() {},
      attempted() {},
      beforeReply() {
        rows.push('HOLDING')
        h.transport.fence('original_hold')
        return false
      },
      replyRefused() {
        rows.push('REFUSED')
        throw new Error('observer unavailable')
      },
    })
    const pending = h.transport.request('turn/start', {})
    h.stdout.write(Buffer.from('{"id":1,"result":{}}\n'))
    await expect(pending).rejects.toThrow('original_hold')
    expect(rows).toEqual(['HOLDING', 'REFUSED'])
  })
})

it('keeps disposable resume and interrupt receipts on their own transport without inferring a terminal outcome', async () => {
  const a = harness(),
    b = harness()
  await Promise.all([initialized(a), initialized(b)])
  for (const [threadId, h] of [
    ['synthetic-a', a],
    ['synthetic-b', b],
  ] as const) {
    const resumed = h.transport.request('thread/resume', { threadId })
    h.stdout.write(jsonl({ id: 2, result: { thread: { id: threadId } } }))
    await expect(resumed).resolves.toEqual({ thread: { id: threadId } })
  }
  const interrupt = a.transport.request('turn/interrupt', { threadId: 'synthetic-a', turnId: 'fixture-turn' })
  a.stdout.write(jsonl({ id: 3, result: {} }))
  await interrupt
  expect(a.onNotification).not.toHaveBeenCalled()
  expect(b.writes).toHaveLength(2)
  expect(Buffer.concat(b.writes).toString()).not.toContain('synthetic-a')
  a.transport.fence('test_cleanup')
  a.stdout.write(jsonl({ method: 'turn/completed', params: { threadId: 'synthetic-a' } }))
  expect(a.onNotification).not.toHaveBeenCalled()
  expect(b.transport.snapshot().status).toBe('open')
})
