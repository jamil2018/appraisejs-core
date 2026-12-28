import { BackLink } from '@/components/navigation/back-link'
import PageHeader from '@/components/typography/page-header'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { inspectLocalCheckout } from '@/services/github-setup/github-setup'

import { GithubConnection } from './github-connection'

export default async function GithubSetupPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const checkout =
    project.kind === 'LOCAL_WORKSPACE' && project.canonicalPath
      ? await inspectLocalCheckout(project.canonicalPath)
      : { ok: false as const, message: 'Select a project with a local checkout, then recheck.' }

  return (
    <section className="min-w-0 space-y-4">
      <BackLink href={withProjectScope('/collaboration/repository', project.id)}>Back to Repository</BackLink>
      <PageHeader>GitHub setup</PageHeader>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{project.displayName}</p>
      <GithubConnection project={project} checkout={checkout} legacy />
    </section>
  )
}
