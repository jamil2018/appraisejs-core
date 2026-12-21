import { z } from 'zod'

import { requireActiveProject } from '@/lib/active-project'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { ServiceError } from '@/services/shared/errors'

const privateNoStore = { 'Cache-Control': 'private, no-store' }
const scopeSchema = z.object({
  project: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._:-]+$/),
  returnTo: z
    .string()
    .regex(/^\/(?:quality-journeys\/|conversations\/[0-9a-f-]{36}\?)/i)
    .max(2048)
    .nullable(),
})

export async function GET(request: Request) {
  const search = new URL(request.url).searchParams
  const scope = scopeSchema.safeParse({ project: search.get('project'), returnTo: search.get('returnTo') })
  if (!scope.success) return new Response(null, { status: 400, headers: privateNoStore })

  try {
    const project = await requireActiveProject(scope.data.project)
    if (project.id !== scope.data.project) return new Response(null, { status: 404, headers: privateNoStore })
    const choices = await readCurrentManagedJourneyProviderChoices({
      targetProjectId: project.id,
      returnTo: scope.data.returnTo ?? undefined,
    })
    return Response.json(choices, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof ServiceError)
      return new Response(null, { status: error.statusCode ?? 400, headers: privateNoStore })
    throw error
  }
}
