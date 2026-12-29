import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { contextualFeedback, landAttempt, landDigest } from '@/services/github-setup/land-agent-contract'
import {
  advanceLandJob,
  cancelLandAttempt,
  landJobStatus,
  landRehearsalEnabled,
  requestLandAgent,
  resolveLandProposal,
} from '@/services/github-setup/land-rehearsal'

const context = { scope: landDigest, attempt: landAttempt }
const input = z.discriminatedUnion('action', [
  z.object({ ...context, action: z.literal('cancel') }).strict(),
  z.object({ ...context, action: z.literal('status') }).strict(),
  z.object({ ...context, action: z.literal('advance') }).strict(),
  z
    .object({ scope: landDigest, action: z.literal('resolve'), revision: landDigest, confirmation: landDigest })
    .strict(),
  z
    .object({
      ...context,
      action: z.literal('request'),
      previous: landDigest.nullable(),
      feedback: contextualFeedback.nullable(),
    })
    .strict(),
])
function projectFromRequest(request: Request) {
  const url = new URL(request.url)
  const [projectId, other] = url.searchParams.getAll('project')
  const host = request.headers.get('host')?.toLowerCase() ?? ''
  const permitted = [
    /^(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/.test(host),
    Boolean(projectId),
    other === undefined,
    request.headers.get('origin') === 'http://' + host,
    Boolean(request.headers.get('content-type')?.startsWith('application/json')),
  ].every(Boolean)
  return permitted ? projectId : null
}

async function readChunks(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 2048) {
      await reader.cancel()
      return { status: 413 } as const
    }
    chunks.push(value)
  }
  return { bytes: Buffer.concat(chunks) } as const
}

async function readLimitedBody(request: Request) {
  const reader = request.body?.getReader()
  return reader ? readChunks(reader) : ({ status: 400 } as const)
}

async function readInput(request: Request) {
  const body = await readLimitedBody(request)
  if ('status' in body) return { response: new Response(null, { status: body.status }) } as const
  const parsed = input.safeParse(JSON.parse(body.bytes.toString('utf8')))
  return parsed.success
    ? ({ data: parsed.data } as const)
    : ({ response: new Response(null, { status: 400 }) } as const)
}

type AttemptInput = Extract<z.infer<typeof input>, { attempt: string }>

async function dispatchExistingAttempt(
  project: ActiveProjectContext,
  data: Exclude<AttemptInput, { action: 'request' }>,
) {
  switch (data.action) {
    case 'cancel':
      return Response.json(await cancelLandAttempt(project, data.scope, data.attempt))
    case 'status':
      return Response.json(await landJobStatus(project, data.scope, data.attempt))
    case 'advance':
      return Response.json(await advanceLandJob(project, data.scope, data.attempt))
  }
}

async function dispatchAttempt(project: ActiveProjectContext, data: AttemptInput) {
  return data.action === 'request'
    ? Response.json(await requestLandAgent(project, data))
    : dispatchExistingAttempt(project, data)
}

async function dispatch(project: ActiveProjectContext, data: z.infer<typeof input>) {
  if (data.action !== 'resolve') return dispatchAttempt(project, data)
  if (data.revision !== data.confirmation) return new Response(null, { status: 400 })
  return Response.json(await resolveLandProposal(project, data.scope, data.revision))
}

export async function POST(request: Request) {
  if (!landRehearsalEnabled()) return new Response(null, { status: 404 })
  const projectId = projectFromRequest(request)
  if (!projectId) return new Response(null, { status: 403 })
  try {
    const body = await readInput(request)
    if ('response' in body) return body.response
    return await dispatch(await requireActiveProjectForMutation(projectId), body.data)
  } catch {
    return new Response(null, { status: 400 })
  }
}
