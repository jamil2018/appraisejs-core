import { requireActiveProject } from '@/lib/active-project'
import { MaterializationSourceContractError } from '@/lib/quality-journey/materialization-source-contract'
import { exportPreparedNativeSource } from '@/services/coordinator/prepared-native-export'
import { ServiceError } from '@/services/shared/errors'

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
export async function GET(req: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  try {
    const query = new URL(req.url).searchParams
    const projectId = query.get('project')
    if (!projectId || [...new Set(query.keys())].some(key => query.getAll(key).length !== 1))
      throw new ServiceError('Choose a single project, environment and framework.', 'VALIDATION', 400)
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) throw new ServiceError('Open Preparation in the selected project.', 'CONFLICT', 409)
    const { journeyId } = await params
    const compiled = await exportPreparedNativeSource({
      targetProjectId: project.id,
      journeyId,
      capsuleId: query.get('capsuleId'),
      capsuleHash: query.get('capsuleHash'),
      environmentId: query.get('environmentId'),
      environmentHash: query.get('environmentHash'),
      target: query.get('target'),
    })
    return new Response(compiled.source, {
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + compiled.filename + '"',
        'X-Appraise-Plan-Hash': compiled.planHash,
      },
    })
  } catch (error) {
    if (error instanceof ServiceError) return new Response(error.message, { status: error.statusCode, headers })
    if (error instanceof MaterializationSourceContractError)
      return new Response('The saved preparation proof could not be verified (' + error.reason + ').', {
        status: 409,
        headers,
      })
    return new Response(
      'The prepared check’s approval, target binding or published definition inventory could not be verified. Reopen Preparation to review it.',
      { status: 409, headers },
    )
  }
}
