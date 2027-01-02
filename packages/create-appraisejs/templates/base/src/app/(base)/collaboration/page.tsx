import { connection } from '@/services/automation-repository/store'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { redirect } from 'next/navigation'

import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { gitCiNavigationItems } from '@/components/navigation/nav-command-helpers'
import { readActiveProjectCookie } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { resolveActiveProject, type ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readCollaborationBinding } from '@/services/repository-collaboration/query-service'
import { readGithubSetupPreference } from '@/services/github-setup/preferences'

import { LegacyHistoryLink } from './legacy-history-link'

export const metadata: Metadata = {
  title: 'Integrations',
  description: 'Manage project repository connections and CI.',
}

type Search = Record<string, string | string[] | undefined>

const descriptions = [
  'Choose GitHub or local Git for your tests and project definitions.',
  'Review generated files and commit changes.',
  'Download tests or set up GitHub Actions.',
]

const rows = 'app-surface divide-y divide-border rounded-xl'
const row = 'app-focus flex min-h-14 items-center gap-3 px-4 py-3 first:rounded-t-xl last:rounded-b-xl hover:bg-muted'

async function GitCiDirectory({ project }: { project: ActiveProjectContext | null }) {
  const [binding, ci, saved] = project
    ? await Promise.all([
        readCollaborationBinding(project.id).catch(() => undefined),
        readGithubSetupPreference(project).catch(() => undefined),
        connection(project).catch(() => undefined),
      ])
    : [null, null, null]
  const repositoryStatus = saved?.destination
    ? saved.destination.repository + ' · ' + saved.destination.branch
    : !saved
      ? 'Repository status unavailable'
      : binding === undefined
        ? 'Repository status unavailable'
        : !binding
          ? 'Repository not configured'
          : binding.remoteAuthRepairRequired
            ? 'Repository needs attention'
            : `Repository configured · ${binding.trackedBranch}`
  const ciStatus = saved?.destination
    ? 'Review workflow changes in Changes'
    : ci === undefined
      ? 'CI setup status unavailable'
      : ci
        ? `Saved CI destination · ${ci.repository} / ${ci.branch}`
        : 'CI destination not saved'
  const statusByRow = [repositoryStatus, null, ciStatus]
  return (
    <section aria-labelledby="git-ci" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="git-ci" className="text-sm font-semibold">
          Git &amp; CI
        </h2>
        {project ? <p className="wrap-anywhere text-sm text-muted-foreground">{project.displayName}</p> : null}
      </div>
      {project ? (
        <div className={rows}>
          {gitCiNavigationItems.map(({ href, label, icon: Icon }, index) => (
            <Link key={href} className={row} prefetch={false} href={withProjectScope(href, project.id)}>
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{label}</span>
                <span className="block text-sm text-muted-foreground">{descriptions[index]}</span>
                {statusByRow[index] && (
                  <span className="block break-all text-xs text-foreground">{statusByRow[index]}</span>
                )}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          ))}
        </div>
      ) : (
        <div className="app-surface space-y-3 rounded-xl p-4">
          <p className="text-sm text-muted-foreground">Select a project to manage its repository, changes, and CI.</p>
          <Button
            nativeButton={false}
            render={<Link href="/projects?selectProject=required&returnTo=%2Fcollaboration" />}
          >
            Select project
          </Button>
        </div>
      )}
    </section>
  )
}

function LegacyOperationLink({ query, projectId }: { query: Search; projectId?: string }) {
  if (query.operation === undefined) {
    return projectId ? <LegacyHistoryLink changesHref={withProjectScope('/collaboration/changes', projectId)} /> : null
  }
  if (!projectId) return <p role="status">This operation is unavailable for the selected project.</p>
  return redirectLegacyOperation(query, projectId)
}

function redirectLegacyOperation(query: Search, projectId: string): never {
  const operation = query.project === projectId && typeof query.operation === 'string' ? query.operation : ''
  redirect(withProjectScope('/collaboration/changes?' + new URLSearchParams({ operation }), projectId))
}

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const query = await searchParams
  const project = await resolveActiveProject({
    urlProjectId: typeof query.project === 'string' ? query.project : undefined,
    cookieProjectId: await readActiveProjectCookie(),
  })

  return (
    <div className="min-w-0 max-w-5xl space-y-6">
      <PageHeader>Integrations</PageHeader>
      <LegacyOperationLink query={query} projectId={project?.id} />
      <GitCiDirectory project={project} />
    </div>
  )
}
