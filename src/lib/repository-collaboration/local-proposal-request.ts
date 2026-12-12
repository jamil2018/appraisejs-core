import { evaluateLocalRequestBoundary } from '@/lib/local-request-boundary'

const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[1-9]\d{0,4})?$/i

export function expectsLocalJson(request: Request) {
  const host = request.headers.get('host') ?? ''
  const origin = request.headers.get('origin')
  if (!loopbackHost.test(host) || origin !== 'http://' + host.toLowerCase()) return false
  if (request.headers.get('content-type')?.split(';', 1)[0] !== 'application/json') return false
  return evaluateLocalRequestBoundary({
    method: request.method,
    host,
    origin,
    forwardedFor: request.headers.get('x-forwarded-for'),
  }).allowed
}

export async function readSmallJson(request: Request, byteLimit: number) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const data = new Uint8Array(byteLimit)
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, offset))) as unknown
      if (offset + value.byteLength > byteLimit) return null
      data.set(value, offset)
      offset += value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export function localProposalJson(value: unknown) {
  return Response.json(value, { headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
}
