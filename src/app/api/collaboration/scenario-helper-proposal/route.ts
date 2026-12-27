import { requireActiveProjectForMutation } from '@/lib/active-project'
import { localProposalJson, parseLocalProjectJson } from '@/lib/repository-collaboration/local-proposal-request'
import { handleHelperProposalJob, helperProposalRequest } from '@/services/github-setup/scenario-helper-proposal-jobs'

export async function POST(request: Request) {
  const parsed = await parseLocalProjectJson(request, helperProposalRequest, 2048, requireActiveProjectForMutation)
  if (!parsed) return localProposalJson({ status: 'invalid' })
  return localProposalJson(
    await handleHelperProposalJob(parsed.project, parsed.input).catch(() => ({ status: 'unavailable' })),
  )
}
