import { z } from 'zod'

import {
  createQualityJourneyDraftAction,
  saveQualityJourneyDraftAction,
} from '@/app/(base)/quality-journeys/quality-journey-actions'
import { readCoordinatorJson } from '@/lib/coordinator-api/request-guard'
import { evaluateLocalRequestBoundary } from '@/lib/local-request-boundary'
import { ServiceError } from '@/services/shared/errors'

const maxDraftBytes = 1024 * 1024
// The action validates the opaque input. Preserve Zod 3 omission semantics at the envelope boundary.
const writeSchema = z.strictObject({ kind: z.enum(['create', 'save']), input: z.unknown().optional() })
const projectIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/)

/** A brief can finish saving after its composer and original project route have unmounted. */
export async function POST(request: Request) {
  const url = new URL(request.url)
  const origin = request.headers.get('origin')
  // Next may normalize its internal URL to localhost even when the browser uses 127.0.0.1.
  const boundary = evaluateLocalRequestBoundary({
    method: 'POST',
    host: request.headers.get('host') ?? url.host,
    origin,
    forwardedFor: request.headers.get('x-forwarded-for'),
  })
  if (!origin || !boundary.allowed) {
    return Response.json({ success: false, error: 'Draft saves require the same Appraise origin.' }, { status: 403 })
  }
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return Response.json({ success: false, error: 'Draft saves require JSON.' }, { status: 415 })
  }
  const project = projectIdSchema.safeParse(url.searchParams.get('project'))
  if (!project.success) {
    return Response.json({ success: false, error: 'Select a project to save this brief.' }, { status: 400 })
  }
  if (Number(request.headers.get('content-length') ?? 0) > maxDraftBytes) {
    return Response.json({ success: false, error: 'The brief is too large.' }, { status: 413 })
  }
  try {
    const write = writeSchema.parse(await readCoordinatorJson(request, maxDraftBytes))
    const response =
      write.kind === 'create'
        ? await createQualityJourneyDraftAction(write.input, project.data)
        : await saveQualityJourneyDraftAction(write.input, project.data, true)
    return Response.json(response, { status: response.status })
  } catch (error) {
    const status = error instanceof ServiceError && error.statusCode === 413 ? 413 : 400
    return Response.json({ success: false, error: 'Invalid draft save request.' }, { status })
  }
}
