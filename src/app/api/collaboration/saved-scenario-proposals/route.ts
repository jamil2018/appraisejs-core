import { requireActiveProject } from '@/lib/active-project'
import {
  expectsLocalJson,
  localProposalJson,
  readSmallJson,
} from '@/lib/repository-collaboration/local-proposal-request'
import { saveScenarioProposalRequest } from '@/lib/repository-collaboration/saved-scenario-proposal'
import { saveLocalScenarioProposal } from '@/services/github-setup/saved-scenario-proposal-service'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const search = new URL(request.url).searchParams
  if (!expectsLocalJson(request) || search.size !== 1) return localProposalJson({ status: 'invalid' })
  const value = saveScenarioProposalRequest.safeParse(await readSmallJson(request, 96_000).catch(() => null))
  const id = search.get('project')
  if (!value.success || id !== value.data.preview.scope.projectId) return localProposalJson({ status: 'invalid' })
  const project = await requireActiveProject(id).catch(() => null)
  if (project?.id !== id) return localProposalJson({ status: 'invalid' })
  return localProposalJson(
    await saveLocalScenarioProposal(project, value.data).catch(() => ({ status: 'unavailable' })),
  )
}
