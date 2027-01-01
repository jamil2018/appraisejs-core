import { createServer, type Socket } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { ownedNativeTargetScope } from './managed-https-admission'

const identifier = z.string().regex(/^[A-Za-z0-9._:-]{1,256}$/)
const requestSchema = z
  .object({
    version: z.literal(1),
    token: z.string().regex(/^[a-f0-9]{64}$/),
    requestId: z.string().uuid(),
    caseId: identifier,
    stepId: identifier,
    origin: z.string().max(256),
    method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().min(1).max(1024),
  })
  .strict()

type Request = z.infer<typeof requestSchema>
export type NativePermissionRequest = Omit<Request, 'token'> & {
  expiresAt: string
  control: string
}
export type NativePermissionAnswer = 'ALLOWED' | 'REFUSED'
type Resolution = NativePermissionAnswer | 'EXPIRED' | 'DISCONNECTED'
type ApprovedStep = { caseId: string; stepId: string; control: string }
type BrokerInput = {
  origin: string
  // Present only for an explicitly frozen owned HTTPS scope. The native worker independently proves TLS.
  httpsTrustHash?: string
  directHttps?: boolean
  directSession?: boolean
  approvedSteps: readonly ApprovedStep[]
  timeoutMs?: number
  allowedMethods?: readonly Request['method'][]
  // Parent must persist exact request/decision bound to the live run before
  // granting. No body, cookies, credentials, or broker token are supplied.
  onPending: (request: NativePermissionRequest) => Promise<void>
  onDecision: (request: NativePermissionRequest, resolution: Resolution) => Promise<void>
}
type Pending = {
  request: NativePermissionRequest
  socket: Socket
  timer: ReturnType<typeof setTimeout>
  admitted: Promise<void>
  settled: boolean
  invalidated: boolean
}
const invalid = () => Error('Native mutation permission is unavailable or not bound to the current approved Action.')
const key = (caseId: string, stepId: string) => JSON.stringify([caseId, stepId])
const safePath = /^\/(?!\/)[A-Za-z0-9._~/-]*(?:\?[A-Za-z0-9._~%&=+-]{1,300})?$/
const sensitive = /password|passwd|secret|token|credential|authorization|bearer|api.?key|session|otp|pin|card.?number/i

/** This prototype admits only one exact owned fixture origin and bounded public
 * path/query values. Do not silently redact or normalize an unreviewable request. */
export function validateNativePermissionRequest(
  value: unknown,
  token: string,
  origin: string,
  approved: readonly ApprovedStep[],
) {
  const request = requestSchema.parse(value)
  if (
    !/^[a-f0-9]{64}$/.test(token) ||
    !timingSafeEqual(Buffer.from(request.token, 'hex'), Buffer.from(token, 'hex')) ||
    request.origin !== origin ||
    !safePath.test(request.path)
  )
    throw invalid()
  const target = new URL(request.path, origin)
  if (
    target.origin !== origin ||
    target.pathname + target.search !== request.path ||
    target.username ||
    target.password ||
    target.hash ||
    [...target.searchParams].some(
      ([name, value]) => sensitive.test(name) || sensitive.test(value) || !/^[A-Za-z0-9._~ -]{0,128}$/.test(value),
    )
  )
    throw invalid()
  const matches = approved.filter(item => item.caseId === request.caseId && item.stepId === request.stepId)
  if (matches.length !== 1 || !matches[0].control || matches[0].control.length > 240) throw invalid()
  const { token: omittedRequestToken, ...scope } = request
  void omittedRequestToken
  return { ...scope, control: matches[0].control }
}

function socketAnswer(socket: Socket, requestId: string, answer: NativePermissionAnswer) {
  if (!socket.destroyed && socket.writable) {
    socket.end(JSON.stringify({ version: 1, requestId, answer }) + '\n')
  }
}

/** Owned process-local broker prototype. A durable grant decision is distinct
 * from the native runner's independent single-use wire-consumption proof.
 * A restart, cancellation, denials, duplicates or unobserved transport cannot
 * authorize a retry or imply that a request was sent. */
export async function startNativePermissionBroker(input: BrokerInput) {
  if (process.platform === 'win32') throw invalid()
  const origin = new URL(input.origin)
  if (input.directSession && !input.directHttps) throw invalid()
  if (input.directHttps) {
    const admitted = await ownedNativeTargetScope(input.origin).catch(() => null)
    if (
      !admitted?.https ||
      !admitted.direct ||
      Boolean(admitted.https && admitted.session) !== Boolean(input.directSession) ||
      admitted.origin !== input.origin ||
      admitted.trustHash !== input.httpsTrustHash
    )
      throw invalid()
  }
  if (
    (origin.protocol !== 'http:' &&
      !(origin.protocol === 'https:' && /^sha256:[a-f0-9]{64}$/.test(input.httpsTrustHash ?? ''))) ||
    (origin.protocol === 'http:' && !!input.httpsTrustHash) ||
    (!input.directHttps && origin.hostname !== '127.0.0.1') ||
    origin.origin !== input.origin ||
    origin.username ||
    origin.password ||
    (!input.directHttps && !origin.port)
  )
    throw invalid()
  const approved = input.approvedSteps.map(step => ({ ...step }))
  if (
    !approved.length ||
    approved.length > 512 ||
    new Set(approved.map(step => key(step.caseId, step.stepId))).size !== approved.length
  )
    throw invalid()
  const allowedMethods = new Set(input.allowedMethods ?? ['POST'])
  if (input.directHttps && (allowedMethods.size !== 1 || !allowedMethods.has('POST'))) throw invalid()
  if (!allowedMethods.size || [...allowedMethods].some(method => !['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)))
    throw invalid()
  const timeoutMs = input.timeoutMs ?? 600000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 600000) throw invalid()
  const directory = await mkdtemp(join(tmpdir(), 'anp-'))
  await chmod(directory, 0o700)
  const socketPath = join(directory, 'permission.sock')
  const token = randomBytes(32).toString('hex')
  const seen = new Set<string>()
  const sockets = new Set<Socket>()
  const finalized = new Set<Promise<unknown>>()
  let current: Pending | null = null
  let closed = false

  async function bounded<T>(operation: Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(invalid()), 5000)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function finish(pending: Pending, resolution: Resolution): Promise<boolean> {
    if (pending.settled || current !== pending) return Promise.resolve(false)
    pending.settled = true
    clearTimeout(pending.timer)
    const intended = resolution === 'ALLOWED' ? 'ALLOWED' : 'REFUSED'
    let answer: NativePermissionAnswer = intended
    const task = (async () => {
      try {
        await bounded(pending.admitted)
        if (
          closed ||
          pending.invalidated ||
          pending.socket.destroyed ||
          Date.parse(pending.request.expiresAt) <= Date.now()
        ) {
          if (answer === 'ALLOWED') resolution = 'EXPIRED'
          answer = 'REFUSED'
        }
        await bounded(input.onDecision(pending.request, resolution))
      } catch {
        answer = 'REFUSED'
      }
      // An allowed decision that cannot be delivered is never a wire receipt.
      if (
        closed ||
        pending.invalidated ||
        pending.socket.destroyed ||
        Date.parse(pending.request.expiresAt) <= Date.now()
      )
        answer = 'REFUSED'
      const live = !pending.socket.destroyed && pending.socket.writable
      socketAnswer(pending.socket, pending.request.requestId, answer)
      if (current === pending) current = null
      return live && answer === intended
    })()
    finalized.add(task)
    void task.finally(() => finalized.delete(task)).catch(() => undefined)
    return task
  }

  const server = createServer({ allowHalfOpen: true }, socket => {
    sockets.add(socket)
    let received = ''
    let accepted = false
    let owned: Pending | null = null
    socket.setEncoding('utf8')
    const onClose = () => {
      sockets.delete(socket)
      if (owned && !owned.settled) void finish(owned, 'DISCONNECTED')
    }
    socket.once('close', onClose)
    socket.on('error', () => socket.destroy())
    // Bound connections that never deliver a complete request.
    socket.setTimeout(5000, () => {
      if (!accepted) socket.destroy()
    })
    socket.on('data', data => {
      const chunk = String(data)
      try {
        if (closed) throw invalid()
        if (accepted) {
          if (chunk.trim()) {
            if (owned && !owned.settled) void finish(owned, 'REFUSED')
            throw invalid()
          }
          return
        }
        received += chunk
        if (Buffer.byteLength(received) > 8192) throw invalid()
        const newline = received.indexOf('\n')
        if (newline < 0) return
        if (received.slice(newline + 1).trim()) throw invalid()
        accepted = true
        socket.setTimeout(0)
        const scope = validateNativePermissionRequest(
          JSON.parse(received.slice(0, newline)),
          token,
          input.origin,
          approved,
        )
        if (!allowedMethods.has(scope.method)) {
          socketAnswer(socket, scope.requestId, 'REFUSED')
          return
        }
        if (seen.has(scope.requestId) || seen.size >= 512 || current) {
          if (current) {
            current.invalidated = true
            if (!current.settled) void finish(current, 'REFUSED')
          }
          socketAnswer(socket, scope.requestId, 'REFUSED')
          return
        }
        seen.add(scope.requestId)
        const request: NativePermissionRequest = { ...scope, expiresAt: new Date(Date.now() + timeoutMs).toISOString() }
        const admitted = Promise.resolve().then(() => input.onPending(request))
        owned = {
          request,
          socket,
          admitted,
          settled: false,
          invalidated: false,
          timer: setTimeout(() => {
            if (owned) void finish(owned, 'EXPIRED')
          }, timeoutMs),
        }
        current = owned
        void admitted.catch(() => {
          if (owned && !owned.settled) void finish(owned, 'REFUSED')
        })
      } catch {
        socket.destroy()
      }
    })
  })
  // Runtime listener errors close only this owned broker; no writes or
  // outstanding permissions survive a lost endpoint.
  server.on('error', () => {
    closed = true
    if (current) void finish(current, 'DISCONNECTED')
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    await chmod(socketPath, 0o600)
  } catch (error) {
    server.close()
    await rm(directory, { recursive: true, force: true })
    throw error
  }

  return {
    socketPath,
    token,
    getPending() {
      return current && !current.settled && Date.parse(current.request.expiresAt) > Date.now() ? current.request : null
    },
    async answer(requestId: string, answer: NativePermissionAnswer) {
      const pending = current
      if (
        !pending ||
        pending.request.requestId !== requestId ||
        pending.settled ||
        closed ||
        Date.parse(pending.request.expiresAt) <= Date.now()
      )
        throw invalid()
      if (!(await finish(pending, answer))) throw invalid()
    },
    async close() {
      closed = true
      if (current) await finish(current, 'REFUSED')
      await Promise.allSettled([...finalized])
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    },
  }
}
