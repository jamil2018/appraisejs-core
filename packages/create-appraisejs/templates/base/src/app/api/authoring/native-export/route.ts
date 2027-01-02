import { requireActiveProject } from '@/lib/active-project'
import prisma from '@/config/db-config'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
export async function GET(request: Request) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    return new Response('Native source review is not enabled.', { headers, status: 404 })
  const query = new URL(request.url).searchParams
  const projectId = query.get('project')
  const artifactHash = query.get('artifact')
  if (query.size !== 2 || !projectId || !artifactHash || !/^sha256:[a-f0-9]{64}$/.test(artifactHash))
    return new Response('Select an exact reviewed native artifact.', { headers, status: 400 })
  try {
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) return new Response('Select the requested project.', { headers, status: 409 })
    const engine =
      project.automationFramework === 'PLAYWRIGHT'
        ? 'playwright'
        : project.automationFramework === 'SELENIUM'
          ? 'selenium'
          : null
    if (!engine) return new Response('Select a project engine.', { headers, status: 409 })
    if (
      await prisma.engineNativeJourneyBinding.findFirst({
        where: { targetProjectId: projectId, artifactHash },
        select: { id: true },
      })
    )
      return new Response('Download Journey source from its current approved preparation.', { headers, status: 409 })
    const zip = await exportRetainedNativeArtifact({
      repository: new EngineNativeArtifactRepository(prisma),
      projectId,
      engine,
      artifactHash,
    })
    return new Response(new Uint8Array(zip), {
      headers: {
        ...headers,
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="appraise-${engine}-native.zip"`,
      },
    })
  } catch {
    return new Response('The retained native artifact is unavailable for this project and engine.', {
      headers,
      status: 409,
    })
  }
}
