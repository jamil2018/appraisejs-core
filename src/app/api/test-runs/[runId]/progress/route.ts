import { NextRequest } from 'next/server'

import { requireActiveProject } from '@/lib/active-project'
import { ServiceError } from '@/services/shared/errors'
import { readTestRunProgress } from '@/services/test-run/run-progress-service'

export const runtime = 'nodejs'

const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  try {
    const project = await requireActiveProject(request.nextUrl.searchParams.get('targetProjectId'))
    const progress = await readTestRunProgress(runId, project.id, request.nextUrl.searchParams.get('case'))
    if (progress) return Response.json(progress, { headers })
    return Response.json({ error: 'Test run not found.' }, { status: 404, headers })
  } catch (error) {
    const status = error instanceof ServiceError && [400, 404].includes(error.statusCode) ? 404 : 500
    return Response.json({ error: 'Test run progress is unavailable.' }, { status, headers })
  }
}
