import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { readDirectNativeHttpsTrust } from './managed-https-admission'
import { startNativePermissionBroker, validateNativePermissionRequest } from './native-permission-broker'

const origin = 'http://127.0.0.1:43218'
const token = 'a'.repeat(64)
const approvedSteps = [{ caseId: 'case', stepId: 'step', control: 'Submit owned fixture' }]
const request = (value = token, requestId = randomUUID()) => ({
  version: 1,
  token: value,
  requestId,
  caseId: 'case',
  stepId: 'step',
  origin,
  method: 'POST',
  path: '/checkout?item=pen',
})
describe('native permission broker request boundary', () => {
  it('binds exact credential-free public fixture request, approved case and step', () => {
    const scope = validateNativePermissionRequest(request(), token, origin, approvedSteps)
    expect(scope).toMatchObject({
      caseId: 'case',
      stepId: 'step',
      method: 'POST',
      path: '/checkout?item=pen',
      control: 'Submit owned fixture',
    })
    expect(scope).not.toHaveProperty('token')
    for (const changed of [
      { ...request(), token: 'b'.repeat(64) },
      { ...request(), stepId: 'unknown' },
      { ...request(), caseId: 'foreign' },
      { ...request(), origin: 'http://127.0.0.1:43219' },
      { ...request(), path: '//external' },
      { ...request(), path: '/checkout?token=private' },
      { ...request(), path: '/a/../checkout' },
      { ...request(), path: '/checkout?item=%2Foutside' },
      { ...request(), body: 'private' },
      { ...request(), method: 'GET' },
    ])
      expect(() => validateNativePermissionRequest(changed, token, origin, approvedSteps)).toThrow()
  })
})
function connect(socketPath: string, value: ReturnType<typeof request>) {
  const socket = createConnection(socketPath)
  let raw = ''
  const response = new Promise<{ version: number; requestId: string; answer: string } | null>((resolve, reject) => {
    socket.setEncoding('utf8')
    socket.on('data', data => {
      raw += data
    })
    socket.once('end', () => resolve(raw.trim() ? JSON.parse(raw.trim()) : null))
    socket.once('error', reject)
    socket.once('connect', () => socket.write(JSON.stringify(value) + '\n'))
  })
  return { socket, response }
}

describe.skipIf(process.env.APPRAISE_NATIVE_PERMISSION_BROKER_SOCKET_PROOF !== '1')(
  'real owned Unix permission socket',
  () => {
    it('requires exact sealed trust before an HTTPS request can be granted', async () => {
      const httpsOrigin = 'https://127.0.0.1:43218'
      const onPending = vi.fn(async () => undefined),
        onDecision = vi.fn(async () => undefined)
      const config = { origin: httpsOrigin, approvedSteps, timeoutMs: 5000, onPending, onDecision }
      await expect(startNativePermissionBroker(config)).rejects.toThrow()
      const broker = await startNativePermissionBroker({ ...config, httpsTrustHash: 'sha256:' + 'f'.repeat(64) })
      try {
        const req = { ...request(broker.token), origin: httpsOrigin }
        const client = connect(broker.socketPath, req)
        await vi.waitFor(() => expect(broker.getPending()?.requestId).toBe(req.requestId))
        await broker.answer(req.requestId, 'ALLOWED')
        expect(await client.response).toMatchObject({ answer: 'ALLOWED', requestId: req.requestId })
        expect(onPending).toHaveBeenCalledWith(expect.objectContaining({ origin: httpsOrigin }))
        expect(
          await connect(broker.socketPath, { ...request(broker.token), origin: 'http://127.0.0.1:43218' }).response,
        ).toBeNull()
      } finally {
        await broker.close()
      }
    })

    it.skipIf(process.platform !== 'linux')(
      'binds direct HTTPS to exact configured trust and only POST without reaching the external host',
      async () => {
        // Only the local Unix broker is exercised; no request is sent to this reserved example origin.
        const target = 'https://example.com'
        vi.stubEnv('APPRAISE_NATIVE_HTTPS_POLICY', undefined)
        vi.stubEnv('APPRAISE_NATIVE_HTTPS_DIRECTORY', undefined)
        vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY', undefined)
        vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_POLICY', 'authorized-request-v1')
        vi.stubEnv('APPRAISE_ENGINE_NATIVE_MANAGED_DIRECT_HTTPS_QUALIFICATION', '1')
        vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_ORIGIN', target)
        vi.stubEnv('APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE', undefined)
        const onPending = vi.fn(async () => undefined),
          onDecision = vi.fn(async () => undefined)
        try {
          const trust = await readDirectNativeHttpsTrust()
          const config = {
            origin: target,
            approvedSteps,
            timeoutMs: 5000,
            onPending,
            onDecision,
            directHttps: true,
            httpsTrustHash: trust,
          }
          await expect(
            startNativePermissionBroker({ ...config, httpsTrustHash: 'sha256:' + 'f'.repeat(64) }),
          ).rejects.toThrow()
          await expect(startNativePermissionBroker({ ...config, origin: 'https://example.net' })).rejects.toThrow()
          await expect(startNativePermissionBroker({ ...config, allowedMethods: ['DELETE'] })).rejects.toThrow()
          const broker = await startNativePermissionBroker(config)
          try {
            const req = { ...request(broker.token), origin: target }
            const client = connect(broker.socketPath, req)
            await vi.waitFor(() => expect(broker.getPending()?.requestId).toBe(req.requestId))
            await broker.answer(req.requestId, 'ALLOWED')
            expect(await client.response).toMatchObject({ answer: 'ALLOWED', requestId: req.requestId })
            expect(
              await connect(broker.socketPath, { ...request(broker.token), origin: 'https://example.net' }).response,
            ).toBeNull()
            expect(onPending).toHaveBeenCalledTimes(1)
          } finally {
            await broker.close()
          }
        } finally {
          vi.unstubAllEnvs()
        }
      },
    )

    it('grants just one authenticated exact request, refuses duplicate/foreign and never journals token', async () => {
      const onPending = vi.fn<(_request: unknown) => Promise<void>>(async () => undefined)
      const onDecision = vi.fn<(_request: unknown, _resolution: unknown) => Promise<void>>(async () => undefined)
      const broker = await startNativePermissionBroker({
        origin,
        approvedSteps,
        timeoutMs: 5000,
        onPending,
        onDecision,
      })
      try {
        const req = request(broker.token)
        const client = connect(broker.socketPath, req)
        await vi.waitFor(() => expect(broker.getPending()?.requestId).toBe(req.requestId))
        await broker.answer(req.requestId, 'ALLOWED')
        expect(await client.response).toEqual({ version: 1, requestId: req.requestId, answer: 'ALLOWED' })
        expect(onDecision).toHaveBeenCalledWith(expect.objectContaining({ requestId: req.requestId }), 'ALLOWED')
        expect(JSON.stringify(onPending.mock.calls)).not.toContain(broker.token)
        expect(JSON.stringify(onDecision.mock.calls)).not.toContain(broker.token)
        const duplicate = connect(broker.socketPath, req)
        expect(await duplicate.response).toEqual({ version: 1, requestId: req.requestId, answer: 'REFUSED' })
        expect(onPending).toHaveBeenCalledTimes(1)
        await expect(broker.answer(req.requestId, 'ALLOWED')).rejects.toThrow()
      } finally {
        await broker.close()
      }
    })
    it('refuses both concurrent requests, expires unanswered and closes without granting on cancellation', async () => {
      const onPending = vi.fn<(_request: unknown) => Promise<void>>(async () => undefined)
      const onDecision = vi.fn<(_request: unknown, _resolution: unknown) => Promise<void>>(async () => undefined)
      const broker = await startNativePermissionBroker({ origin, approvedSteps, timeoutMs: 600, onPending, onDecision })
      try {
        const a = request(broker.token)
        const first = connect(broker.socketPath, a)
        await vi.waitFor(() => expect(broker.getPending()?.requestId).toBe(a.requestId))
        const b = request(broker.token)
        const second = connect(broker.socketPath, b)
        expect(await first.response).toMatchObject({ requestId: a.requestId, answer: 'REFUSED' })
        expect(await second.response).toMatchObject({ requestId: b.requestId, answer: 'REFUSED' })
        await expect(broker.answer(a.requestId, 'ALLOWED')).rejects.toThrow()
        const c = request(broker.token)
        const late = connect(broker.socketPath, c)
        expect(await late.response).toMatchObject({ requestId: c.requestId, answer: 'REFUSED' })
        expect(onDecision).toHaveBeenCalledWith(expect.objectContaining({ requestId: c.requestId }), 'EXPIRED')
        await expect(broker.answer(c.requestId, 'ALLOWED')).rejects.toThrow()
        const d = request(broker.token)
        const cancelled = connect(broker.socketPath, d)
        await vi.waitFor(() => expect(broker.getPending()?.requestId).toBe(d.requestId))
        await broker.close()
        expect(await cancelled.response).toMatchObject({ requestId: d.requestId, answer: 'REFUSED' })
        expect(onDecision.mock.calls.every(call => call[1] !== 'ALLOWED')).toBe(true)
      } finally {
        await broker.close().catch(() => undefined)
      }
    })
    it('denies if durable decision cannot be recorded', async () => {
      const broker = await startNativePermissionBroker({
        origin,
        approvedSteps,
        timeoutMs: 5000,
        onPending: async () => undefined,
        onDecision: async () => {
          throw Error('Storage unavailable')
        },
      })
      try {
        const req = request(broker.token)
        const client = connect(broker.socketPath, req)
        await vi.waitFor(() => expect(broker.getPending()?.requestId).toBe(req.requestId))
        await expect(broker.answer(req.requestId, 'ALLOWED')).rejects.toThrow()
        expect(await client.response).toMatchObject({ requestId: req.requestId, answer: 'REFUSED' })
      } finally {
        await broker.close()
      }
    })
  },
)
