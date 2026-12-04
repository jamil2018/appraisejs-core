import { z } from 'zod'

import { requireActiveProject } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { readJourneyComposerArtifacts } from '@/services/coordinator/quality-journey-composer-artifacts'
import { ServiceError } from '@/services/shared/errors'

const headers = { 'Cache-Control': 'private, no-store' }
const scopeSchema = z.object({
  journeyId: qualityJourneyIdentifierSchema,
  projectId: qualityJourneyIdentifierSchema,
})

async function readScopedArtifacts({ journeyId, projectId }: z.infer<typeof scopeSchema>) {
  const project = await requireActiveProject(projectId)
  if (project.id !== projectId) throw new ServiceError('Project scope was not found.', 'NOT_FOUND', 404)
  return readJourneyComposerArtifacts({ journeyId, targetProjectId: project.id })
}

export async function GET(request: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  const { journeyId } = await params
  const scope = scopeSchema.safeParse({ journeyId, projectId: new URL(request.url).searchParams.get('project') })
  if (!scope.success) return new Response(null, { status: 400, headers })

  return readScopedArtifacts(scope.data).then(
    artifacts => Response.json(artifacts, { headers }),
    error => {
      if (error instanceof ServiceError) return new Response(null, { status: error.statusCode ?? 400, headers })
      throw error
    },
  )
}
