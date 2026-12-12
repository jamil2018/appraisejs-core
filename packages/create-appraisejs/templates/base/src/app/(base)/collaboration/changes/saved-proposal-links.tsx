import Link from 'next/link'

import { withProjectScope } from '@/lib/project-scope'
import { savedProposalsPath } from '@/lib/repository-collaboration/saved-scenario-proposal'
import { recentSavedScenarioProposals } from '@/services/github-setup/saved-scenario-proposal-service'

export async function SavedProposalLinks({ project }: { project: string }) {
  const [latest] = await recentSavedScenarioProposals(project).catch(() => [])
  if (!latest) return null
  return (
    <Link
      prefetch={false}
      className="app-focus inline-flex min-h-11 items-center rounded text-sm text-primary underline-offset-4 hover:underline"
      href={withProjectScope(savedProposalsPath + '/' + latest.id, project)}
    >
      Return to review
    </Link>
  )
}
