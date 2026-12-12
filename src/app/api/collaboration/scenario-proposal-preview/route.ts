import {
  expectsLocalJson,
  localProposalJson as json,
  readSmallJson,
} from '@/lib/repository-collaboration/local-proposal-request'
import { requireActiveProject } from '@/lib/active-project'
import { scenarioPreviewRequest } from '@/lib/repository-collaboration/scenario-proposal'
import { previewLocalScenarioProposal } from '@/services/github-setup/scenario-proposal-preview'

export const runtime = 'nodejs'
const byteLimit = 16_384
async function scopedInput(request: Request) {
  const search = new URL(request.url).searchParams
  if (search.size !== 1) return null
  const verified = scenarioPreviewRequest.safeParse(await readSmallJson(request, byteLimit).catch(() => null))
  if (!verified.success || search.get('project') !== verified.data.scope.projectId) return null
  return verified.data
}

// Local preview only. Recompiles an isolated copy without a provider, execution, or persistence.
export async function POST(request: Request) {
  if (!expectsLocalJson(request)) return json({ status: 'invalid' })
  const input = await scopedInput(request)
  if (!input) return json({ status: 'invalid' })
  const project = await requireActiveProject(input.scope.projectId).catch(() => null)
  if (project?.id !== input.scope.projectId) return json({ status: 'invalid' })
  return json(await previewLocalScenarioProposal(project, input).catch(() => ({ status: 'unavailable' })))
}
