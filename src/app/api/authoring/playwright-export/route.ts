import { requireActiveProject } from '@/lib/active-project'
import { deterministicPlaywrightZip, playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import { exportPlaywrightProject } from '@/services/coordinator/playwright-project-export'
import { ServiceError } from '@/services/shared/errors'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  const projectId = query.get('project')
  const review = query.get('review')
  if (query.size !== 2 || !projectId || !review || !/^[a-f0-9]{64}$/.test(review))
    return new Response('Review a single project export in Export & CI first.', { headers, status: 400 })
  try {
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) throw new ServiceError('Select the requested project.', 'CONFLICT', 409)
    const files = await exportPlaywrightProject(project.id)
    if (playwrightProjectFingerprint(files) !== review)
      throw new ServiceError('The export changed. Refresh the project export review.', 'CONFLICT', 409)
    const zip = await deterministicPlaywrightZip(files)
    return new Response(new Uint8Array(zip), {
      headers: {
        ...headers,
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="appraise-playwright-project.zip"',
      },
    })
  } catch (error) {
    if (error instanceof ServiceError)
      return Response.json(
        { error: error.message, issues: error.details?.issues },
        { headers, status: error.statusCode },
      )
    return new Response('The project export could not be generated.', { headers, status: 500 })
  }
}
