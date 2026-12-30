import { requireActiveProject } from '@/lib/active-project'
import { readJourneyLiveView } from '@/services/coordinator/journey-live-view'
import { ServiceError } from '@/services/shared/errors'

const scopedId = /^[A-Za-z0-9._:-]{1,200}$/

// Reads the picture held in memory. Never starts a browser or repeats an inspection.
export async function GET(request: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  const { journeyId } = await params
  const query = new URL(request.url).searchParams
  const projectId = query.get('project')
  if (!projectId || !scopedId.test(projectId) || !scopedId.test(journeyId)) return new Response(null, { status: 400 })
  try {
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) return new Response(null, { status: 404 })
  } catch (error) {
    if (error instanceof ServiceError) return new Response(null, { status: error.statusCode ?? 400 })
    throw error
  }
  const view = readJourneyLiveView(
    { journeyId, targetProjectId: projectId },
    Number(query.get('after')) || 0,
    query.get('show') === 'personal',
  )
  return Response.json(view, { headers: { 'Cache-Control': 'private, no-store, no-transform' } })
}
