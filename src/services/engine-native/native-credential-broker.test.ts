import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { readFile, stat } from 'node:fs/promises'
import { expect, it, vi, describe } from 'vitest'
import { startNativeCredentialBroker, validateNativeCredentialRequest } from './native-credential-broker'

const scope = { caseId: 'case-1', environmentId: 'env-1', origin: 'http://127.0.0.1:43217' }
const password = 'synthetic-private-pass-93!'
const username = 'synthetic-private-user'
const req = (token: string) => ({ version: 1, token, requestId: randomUUID(), ...scope })
const physical = process.env.APPRAISE_NATIVE_CREDENTIAL_BROKER_SOCKET_PROOF === '1'
const exchange = (socketPath: string, input: unknown) =>
  new Promise<string>((resolve, reject) => {
    const socket = createConnection(socketPath)
    let output = ''
    socket.setTimeout(2500, () => {
      socket.destroy()
      reject(Error('socket timeout'))
    })
    socket.once('connect', () => socket.write(JSON.stringify(input) + '\n'))
    socket.on('data', chunk => {
      output += chunk.toString()
    })
    socket.on('error', error => {
      if (['ECONNRESET', 'EPIPE'].includes((error as NodeJS.ErrnoException).code ?? '')) resolve(output)
      else reject(error)
    })
    socket.once('close', () => resolve(output))
  })
it('requires a strict one-case, same environment, exact origin and one opaque request ID', () => {
  const token = 'a'.repeat(64)
  const sample = req(token)
  expect(validateNativeCredentialRequest(sample, token, scope)).toEqual({
    version: 1,
    requestId: sample.requestId,
    ...scope,
  })
  for (const bad of [
    { ...sample, token: 'b'.repeat(64) },
    { ...sample, caseId: 'other' },
    { ...sample, environmentId: 'other' },
    { ...sample, origin: 'http://127.0.0.1:1' },
    { ...sample, password },
    { ...sample, requestId: 'not-id' },
  ])
    expect(() => validateNativeCredentialRequest(bad, token, scope)).toThrow('unavailable')
})
describe.skipIf(!physical)('real private owned Unix socket credential proof', () => {
  it('issues one value only for exact scope, after durable opaque issue; duplicate and wrong scope receive no value', async () => {
    const resolve = vi.fn(async () => ({ username, password }))
    const onIssue = vi.fn(async () => {})
    const broker = await startNativeCredentialBroker({ ...scope, resolve, onIssue })
    try {
      expect((await stat(broker.socketPath)).mode & 0o777).toBe(0o600)
      expect(await exchange(broker.socketPath, { ...req(broker.token), environmentId: 'wrong' })).toBe('')
      expect(resolve).not.toHaveBeenCalled()
      const request = req(broker.token)
      const wire = await exchange(broker.socketPath, request)
      expect(JSON.parse(wire)).toEqual({ version: 1, requestId: request.requestId, password, username })
      expect(onIssue).toHaveBeenCalledExactlyOnceWith({ version: 1, requestId: request.requestId, ...scope })
      expect(broker.issued()).toEqual({ version: 1, requestId: request.requestId, ...scope })
      expect(await exchange(broker.socketPath, request)).toBe('')
      expect(await exchange(broker.socketPath, req(broker.token))).toBe('')
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(onIssue.mock.calls)).not.toContain(password)
      expect(JSON.stringify(onIssue.mock.calls)).not.toContain(username)
      expect(JSON.stringify(onIssue.mock.calls)).not.toContain(broker.token)
    } finally {
      await broker.close()
    }
    await expect(readFile(broker.socketPath)).rejects.toThrow()
  })
  it('refuses a credential when durable issue fails and never retries that consumed capability', async () => {
    const resolve = vi.fn(async () => ({ password }))
    const broker = await startNativeCredentialBroker({
      ...scope,
      resolve,
      onIssue: async () => {
        throw Error(password)
      },
    })
    try {
      expect(await exchange(broker.socketPath, req(broker.token))).toBe('')
      expect(await exchange(broker.socketPath, req(broker.token))).toBe('')
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(broker.issued()).toBeNull()
    } finally {
      await broker.close()
    }
  })
  it('cancels pending credential resolution without releasing or persisting the value', async () => {
    let finish!: (value: { password: string }) => void
    let entered!: () => void
    const enteredPromise = new Promise<void>(r => {
      entered = r
    })
    const waiting = new Promise<{ password: string }>(r => {
      finish = r
    })
    const onIssue = vi.fn(async () => {})
    const broker = await startNativeCredentialBroker({
      ...scope,
      resolve: () => {
        entered()
        return waiting
      },
      onIssue,
    })
    const pending = exchange(broker.socketPath, req(broker.token))
    await enteredPromise
    await broker.close()
    finish({ password })
    expect(await pending).toBe('')
    expect(onIssue).not.toHaveBeenCalled()
    expect(broker.issued()).toBeNull()
  })
})
