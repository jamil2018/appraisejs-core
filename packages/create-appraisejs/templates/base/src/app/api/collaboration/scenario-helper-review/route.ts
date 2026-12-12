import { requireActiveProject } from '@/lib/active-project'
import {
  expectsLocalJson,
  localProposalJson,
  readSmallJson,
} from '@/lib/repository-collaboration/local-proposal-request'
import { keepHelperRequest, keepScenarioHelperLocal } from '@/services/github-setup/scenario-helper-review'

export async function POST(request: Request) {
  const search = new URL(request.url).searchParams
  const id = search.get('project')
  if (!id || search.size !== 1 || !expectsLocalJson(request)) return localProposalJson({ status: 'invalid' })
  const input = keepHelperRequest.safeParse(await readSmallJson(request, 1024).catch(() => null))
  const project = input.success ? await requireActiveProject(id).catch(() => null) : null
  if (!input.success || project?.id !== id) return localProposalJson({ status: 'invalid' })
  return localProposalJson(await keepScenarioHelperLocal(project, input.data))
}
