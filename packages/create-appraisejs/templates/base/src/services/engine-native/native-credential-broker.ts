import { createServer, type Socket } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,256}$/)
const tokenSchema = z.string().regex(/^[a-f0-9]{64}$/)
const requestSchema = z
  .object({
    version: z.literal(1),
    token: tokenSchema,
    requestId: z.string().uuid(),
    caseId: id,
    environmentId: id,
    origin: z.string().max(256),
  })
  .strict()
const credentialSchema = z
  .object({ password: z.string().min(1).max(4096), username: z.string().min(1).max(512).optional() })
  .strict()
const MAX_REQUEST = 32768
const invalid = () => Error('Native credential retrieval is unavailable for this exact reviewed case.')
type Request = z.infer<typeof requestSchema>
type Credential = z.infer<typeof credentialSchema>
export type NativeCredentialIssue = Omit<Request, 'token'>
type Scope = Pick<Request, 'caseId' | 'environmentId' | 'origin'>

/** Validate only opaque identity and capability; the value never appears here. */
export function validateNativeCredentialRequest(
  value: unknown,
  capability: string,
  scope: Scope,
): NativeCredentialIssue {
  const parsed = requestSchema.safeParse(value)
  if (!parsed.success || !tokenSchema.safeParse(capability).success) throw invalid()
  const { token, ...request } = parsed.data
  if (
    !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(capability, 'hex')) ||
    request.caseId !== scope.caseId ||
    request.environmentId !== scope.environmentId ||
    request.origin !== scope.origin
  )
    throw invalid()
  return request
}

type Input = Scope & {
  /** Must resolve only the already-reviewed environment's runtime credential reference. */
  resolve: () => Promise<Credential>
  /** Persist only the opaque issue metadata before any secret is released. */
  onIssue: (issue: NativeCredentialIssue) => Promise<void>
  timeoutMs?: number
}

/**
 * One owned POSIX socket capability, one exact admitted case/env/origin.
 * A durable issue is not browser fill or login proof. No secret or capability
 * enters the durable hook, argv, source, or diagnostics.
 */
export async function startNativeCredentialBroker(input: Input) {
  const origin = new URL(input.origin)
  if (
    process.platform === 'win32' ||
    origin.protocol !== 'http:' ||
    origin.hostname !== '127.0.0.1' ||
    origin.origin !== input.origin ||
    !origin.port ||
    origin.username ||
    origin.password ||
    !id.safeParse(input.caseId).success ||
    !id.safeParse(input.environmentId).success
  )
    throw invalid()
  const timeoutMs = input.timeoutMs ?? 2000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 2000) throw invalid()
  const dir = await mkdtemp(join(tmpdir(), 'anc-'))
  await chmod(dir, 0o700)
  const socketPath = join(dir, 'credential.sock')
  const token = randomBytes(32).toString('hex')
  const sockets = new Set<Socket>()
  let closed = false
  let claimed = false
  let issued: NativeCredentialIssue | undefined
  const server = createServer({ allowHalfOpen: false }, socket => {
    if (closed || sockets.size >= 4 || claimed) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    const deadline = setTimeout(() => socket.destroy(), timeoutMs)
    deadline.unref()
    socket.once('close', () => {
      clearTimeout(deadline)
      sockets.delete(socket)
    })
    socket.setTimeout(timeoutMs, () => socket.destroy())
    let inputBytes = Buffer.alloc(0)
    let received = false
    socket.on('data', chunk => {
      if (closed || received || claimed) {
        socket.destroy()
        return
      }
      if (inputBytes.length + chunk.length > MAX_REQUEST) {
        socket.destroy()
        return
      }
      inputBytes = Buffer.concat([inputBytes, chunk])
      const newline = inputBytes.indexOf(10)
      if (newline === -1) return
      if (newline !== inputBytes.length - 1) {
        socket.destroy()
        return
      }
      received = true
      let request: NativeCredentialIssue
      try {
        request = validateNativeCredentialRequest(JSON.parse(inputBytes.toString('utf8').trim()), token, input)
      } catch {
        socket.destroy()
        return
      }
      inputBytes = Buffer.alloc(0)
      // Consume the capability BEFORE resolving or performing asynchronous durable IO.
      claimed = true
      void (async () => {
        try {
          const secret = credentialSchema.parse(await input.resolve())
          if (closed || socket.destroyed || !socket.writable) return
          const wire = JSON.stringify({ version: 1, requestId: request.requestId, ...secret }) + '\n'
          if (Buffer.byteLength(wire) > MAX_REQUEST) throw invalid()
          await input.onIssue(request)
          if (closed || socket.destroyed || !socket.writable) return
          issued = request
          socket.end(wire)
        } catch {
          // Never include resolver exceptions or secret values in errors.
          socket.destroy()
        }
      })()
    })
  })
  // Keep idle and transport errors value-free.
  server.on('error', () => {
    if (closed) return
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
  } catch {
    closed = true
    await rm(dir, { recursive: true, force: true })
    throw invalid()
  }
  const close = async () => {
    if (closed) return
    closed = true
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
  return { socketPath, token, environmentId: input.environmentId, issued: () => issued ?? null, close }
}
