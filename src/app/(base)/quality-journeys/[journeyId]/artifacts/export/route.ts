import { requireActiveProject } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { exportQualityJourney } from '@/services/coordinator/quality-journey-artifact-library-service'
import { ServiceError } from '@/services/shared/errors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store, max-age=0' }

export async function GET(request: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  const [{ journeyId }, url] = await Promise.all([params, Promise.resolve(new URL(request.url))])
  const projectId = url.searchParams.get('project')
  if (
    !qualityJourneyIdentifierSchema.safeParse(journeyId).success ||
    !qualityJourneyIdentifierSchema.safeParse(projectId).success
  )
    return new Response(null, { status: 400, headers })
  try {
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) return new Response(null, { status: 404, headers })
    const exportValue = await exportQualityJourney({ journeyId, targetProjectId: project.id })
    return new Response(JSON.stringify(exportValue, null, 2), {
      headers: {
        ...headers,
        'Content-Disposition': `attachment; filename="quality-journey-${journeyId}.json"`,
        'Content-Type': 'application/json; charset=utf-8',
      },
    })
  } catch (error) {
    if (error instanceof ServiceError) return new Response(null, { status: error.statusCode, headers })
    throw error
  }
}
