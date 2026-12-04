import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { contextualFeedback, landAttempt, landDigest } from '@/services/github-setup/land-agent-contract'
import {
  advanceLandJob,
  cancelLandAttempt,
  landJobStatus,
  landRehearsalEnabled,
  requestLandAgent,
} from '@/services/github-setup/land-rehearsal'

const context = { scope: landDigest, attempt: landAttempt }
const input = z.discriminatedUnion('action', [
  z.object({ ...context, action: z.literal('cancel') }).strict(),
  z.object({ ...context, action: z.literal('status') }).strict(),
  z.object({ ...context, action: z.literal('advance') }).strict(),
  z
    .object({
      ...context,
      action: z.literal('request'),
      previous: landDigest.nullable(),
      feedback: contextualFeedback.nullable(),
    })
    .strict(),
])
export async function POST(request: Request) {
  if (!landRehearsalEnabled()) return new Response(null, { status: 404 })
  const url = new URL(request.url)
  const [projectId, other] = url.searchParams.getAll('project')
  const host = request.headers.get('host')?.toLowerCase()
  // Next's internal Request URL can use a different authority than the
  // browser. The fixture accepts only an exact loopback browser Origin.
  if (
    !host ||
    !/^(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/.test(host) ||
    !projectId ||
    other !== undefined ||
    request.headers.get('origin') !== 'http://' + host ||
    !request.headers.get('content-type')?.startsWith('application/json')
  )
    return new Response(null, { status: 403 })
  try {
    const reader = request.body?.getReader()
    if (!reader) return new Response(null, { status: 400 })
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 2048) {
        await reader.cancel()
        return new Response(null, { status: 413 })
      }
      chunks.push(value)
    }
    const parsed = input.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (!parsed.success) return new Response(null, { status: 400 })
    const project = await requireActiveProjectForMutation(projectId)
    if (parsed.data.action === 'cancel')
      return Response.json(await cancelLandAttempt(project, parsed.data.scope, parsed.data.attempt))
    if (parsed.data.action === 'status')
      return Response.json(await landJobStatus(project, parsed.data.scope, parsed.data.attempt))
    if (parsed.data.action === 'advance')
      return Response.json(await advanceLandJob(project, parsed.data.scope, parsed.data.attempt))
    return Response.json(await requestLandAgent(project, parsed.data))
  } catch {
    return new Response(null, { status: 400 })
  }
}
