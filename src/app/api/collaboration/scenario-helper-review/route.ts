import { requireActiveProject } from '@/lib/active-project'
import { localProposalJson, parseLocalProjectJson } from '@/lib/repository-collaboration/local-proposal-request'
import { keepHelperRequest, keepScenarioHelperLocal } from '@/services/github-setup/scenario-helper-review'

export async function POST(request: Request) {
  const parsed = await parseLocalProjectJson(request, keepHelperRequest, 1024, requireActiveProject)
  if (!parsed) return localProposalJson({ status: 'invalid' })
  return localProposalJson(await keepScenarioHelperLocal(parsed.project, parsed.input))
}
