import type { Metadata } from 'next'
import Link from 'next/link'
import { ChevronRight, Cpu } from 'lucide-react'
import { redirect } from 'next/navigation'

import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { gitCiNavigationItems } from '@/components/navigation/nav-command-helpers'
import { readActiveProjectCookie } from '@/lib/active-project'
import { AI_PROVIDERS_PATH, withProjectScope } from '@/lib/project-scope'
import { resolveActiveProject, type ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readCollaborationBinding } from '@/services/repository-collaboration/query-service'
import { readGithubSetupPreference } from '@/services/github-setup/preferences'

import { resolveSavedWorkReturn } from '../settings/saved-work-return'

import { LegacyHistoryLink } from './legacy-history-link'

export const metadata: Metadata = {
  title: 'Integrations',
  description: 'Manage project repository connections and AI providers on this host.',
}

type Search = Record<string, string | string[] | undefined>

const descriptions = [
  'Connect a local checkout, remote, and tracked branch.',
  'Prepare changes and review repository operations.',
  'Download tests or set up GitHub Actions.',
]

const rows = 'app-surface divide-y divide-border rounded-xl'
const row = 'app-focus flex min-h-14 items-center gap-3 px-4 py-3 first:rounded-t-xl last:rounded-b-xl hover:bg-muted'

async function GitCiDirectory({ project }: { project: ActiveProjectContext | null }) {
  const [binding, ci] = project
    ? await Promise.all([
        readCollaborationBinding(project.id).catch(() => undefined),
        readGithubSetupPreference(project).catch(() => undefined),
      ])
    : [null, null]
  const repositoryStatus =
    binding === undefined
      ? 'Repository status unavailable'
      : !binding
        ? 'Repository not configured'
        : binding.remoteAuthRepairRequired
          ? 'Repository needs attention'
          : `Repository configured · ${binding.trackedBranch}`
  const ciStatus =
    ci === undefined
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
                  <span className="block break-words text-xs text-foreground">{statusByRow[index]}</span>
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

function HostDirectory({ projectId, returnTo }: { projectId?: string; returnTo?: string }) {
  const providers = returnTo ? AI_PROVIDERS_PATH + '?' + new URLSearchParams({ returnTo }) : AI_PROVIDERS_PATH
  return (
    <section aria-labelledby="host-integrations" className="space-y-2">
      <h2 id="host-integrations" className="text-sm font-semibold">
        This host
      </h2>
      <div className={rows}>
        <Link className={row} prefetch={false} href={projectId ? withProjectScope(providers, projectId) : providers}>
          <Cpu aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">AI providers</span>
            <span className="block text-sm text-muted-foreground">Manage provider accounts on this host.</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </Link>
      </div>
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
  const savedWork = await resolveSavedWorkReturn(query.returnTo, project?.id)
  return (
    <div className="min-w-0 max-w-5xl space-y-6">
      <PageHeader>Integrations</PageHeader>
      <LegacyOperationLink query={query} projectId={project?.id} />
      <GitCiDirectory project={project} />
      <HostDirectory projectId={project?.id} returnTo={savedWork?.href} />
    </div>
  )
}
