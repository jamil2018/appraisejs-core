import type { z } from 'zod'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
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

function projectRequestId(request: Request) {
  const search = new URL(request.url).searchParams
  const id = search.get('project')
  return id && search.size === 1 && expectsLocalJson(request) ? id : null
}

async function parseLocalBody<T extends z.ZodTypeAny>(request: Request, schema: T, byteLimit: number) {
  return schema.safeParse(await readSmallJson(request, byteLimit).catch(() => null))
}

function matchingProject<T>(id: string, project: ActiveProjectContext | null, input: T) {
  return project?.id === id ? { project, input } : null
}

export async function parseLocalProjectJson<T extends z.ZodTypeAny>(
  request: Request,
  schema: T,
  byteLimit: number,
  resolve: (id: string) => Promise<ActiveProjectContext>,
): Promise<{ project: ActiveProjectContext; input: z.output<T> } | null> {
  const id = projectRequestId(request)
  if (!id) return null
  const parsed = await parseLocalBody(request, schema, byteLimit)
  if (!parsed.success) return null
  const project = await resolve(id).catch(() => null)
  return matchingProject(id, project, parsed.data)
}
