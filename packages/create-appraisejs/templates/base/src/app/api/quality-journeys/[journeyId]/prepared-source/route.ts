import { requireActiveProject, requireActiveProjectForMutation } from '@/lib/active-project'
import { MaterializationSourceContractError } from '@/lib/quality-journey/materialization-source-contract'
import { exportPreparedNativeSource, preparedSourceRequest } from '@/services/coordinator/prepared-native-export'
import prisma from '@/config/db-config'
import {
  prepareJourneyNativeSource,
  downloadRetainedJourneyNativeSource,
} from '@/services/engine-native/journey-native-source'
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
    const input = {
      targetProjectId: project.id,
      journeyId,
      capsuleId: query.get('capsuleId'),
      capsuleHash: query.get('capsuleHash'),
      environmentId: query.get('environmentId'),
      environmentHash: query.get('environmentHash'),
      target: query.get('target'),
    }
    if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') {
      const retained = await downloadRetainedJourneyNativeSource(prisma, preparedSourceRequest.parse(input))
      return new Response(new Uint8Array(retained.zip), {
        headers: {
          ...headers,
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="appraise-' + retained.engine + '-native.zip"',
          'X-Appraise-Artifact-Hash': retained.artifactHash,
        },
      })
    }
    const compiled = await exportPreparedNativeSource(input)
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

/** Explicit native preparation/review; downloading is always a separate retained-byte read. */
export async function POST(req: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    return new Response('Native review not enabled.', { status: 404, headers })
  try {
    const { journeyId } = await params
    const input = preparedSourceRequest.parse(await req.json())
    if (input.journeyId !== journeyId) throw new ServiceError('Choose the exact approved Journey.', 'CONFLICT', 409)
    const project = await requireActiveProjectForMutation(input.targetProjectId)
    if (project.id !== input.targetProjectId) throw new ServiceError('Choose the requested project.', 'CONFLICT', 409)
    const prepared = await prisma.$transaction(tx => prepareJourneyNativeSource(tx, input), { timeout: 30000 })
    return Response.json(
      {
        artifactHash: prepared.artifactHash,
        engine: prepared.artifact.engine,
        executableHash: prepared.artifact.executableHash,
        files: prepared.artifact.files.map(({ path, source }) => ({ path, source })),
      },
      { headers },
    )
  } catch (error) {
    // Frozen-source verification can contain identifiers; do not expose unfiltered internals.
    return new Response(
      error instanceof ServiceError
        ? error.message
        : 'The selected engine cannot prepare this exact approved check. Review current scenario, Actions, and environment.',
      { status: 409, headers },
    )
  }
}
