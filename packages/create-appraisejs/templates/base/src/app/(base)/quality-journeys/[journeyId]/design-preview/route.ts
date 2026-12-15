import { requireActiveProject } from '@/lib/active-project'
import { readJourneyDesigner } from '@/services/coordinator/journey-design-service'
import { ServiceError } from '@/services/shared/errors'

const scopedId = /^[A-Za-z0-9._:-]{1,200}$/

// Reading the saved checkpoint never wakes a worker, captures a page or authorizes a new effect.
export async function GET(request: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  const { journeyId } = await params
  const projectId = new URL(request.url).searchParams.get('project')
  if (!projectId || !scopedId.test(projectId) || !scopedId.test(journeyId)) return new Response(null, { status: 400 })
  try {
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) return new Response(null, { status: 404 })
    const view = await readJourneyDesigner({ journeyId, targetProjectId: project.id })
    if (!view) return new Response(null, { status: 404 })
    const headers = { 'Cache-Control': 'private, no-store, no-transform' }
    const state = { projectId, journeyId, version: view.version, status: view.status }
    if (view.status !== 'RUNNING') return Response.json(state, { headers })
    return Response.json(
      {
        ...state,
        observation: view.observations.at(-1),
        checkpoint: view.checkpoints.at(-1),
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof ServiceError) return new Response(null, { status: error.statusCode ?? 400 })
    throw error
  }
}
