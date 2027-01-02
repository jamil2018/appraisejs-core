import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { connection } from '@/services/automation-repository/store'
import { AutomationPublication } from './automation-publication'
import { GitBranch, GitMerge } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'

import PageHeader from '@/components/typography/page-header'
import { requireActiveProject, requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import {
  confirmBranchChange,
  reviewBranchChanges,
  type BranchActionResult,
} from '@/services/github-setup/branch-changes'
import { reviewLandRehearsal } from '@/services/github-setup/land-rehearsal'
import { readGithubSetupPreference } from '@/services/github-setup/preferences'
import { readPullReviewScope } from '@/services/github-setup/pull-code-review'
import { readCollaborationExchangeReview } from '@/services/repository-collaboration/exchange-review-service'
import { readCollaborationChanges, readCollaborationOperation } from '@/services/repository-collaboration/query-service'
import { readCollaborationSyncOverview } from '@/services/repository-collaboration/sync-overview-service'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { ChangesControls } from '../collaboration-controls'
import { SyncHeader } from '../sync-header'
import { LandReviewCard } from '../export-ci/land-review-card'
import { SavedProposalLinks } from './saved-proposal-links'
import { BranchChanges } from './branch-changes'
import { HostedCodeReview, LocalCodeReview, OpenPullReview } from './code-review'

export const metadata: Metadata = { title: 'Changes' }

const changesPath = '/collaboration/changes'
const repositoryPath = '/collaboration/repository'
const surface = 'min-w-0 space-y-3 rounded-xl border border-border/60 bg-card/35 p-4 sm:p-5'
const link = 'app-focus rounded text-sm text-primary underline underline-offset-4'

function branchPullLink(
  project: ActiveProjectContext,
  branch: Awaited<ReturnType<typeof reviewBranchChanges>>['card'],
) {
  if (!branch.pull || !branch.repository || !branch.base) return null
  return pullReviewLink(project, branch.pull, branch.repository, branch.base)
}

async function pullReviewLink(project: ActiveProjectContext, number: number, repository: string, branch: string) {
  const scope = await readPullReviewScope(project, { repository, branch })
  if (!scope) return null
  return (
    <Link
      className={link + ' mr-4'}
      prefetch={false}
      href={withProjectScope(
        changesPath + '?' + new URLSearchParams({ pr: String(number), pullScope: scope }),
        project.id,
      )}
    >
      Review pull request in AppraiseJS
    </Link>
  )
}

async function GitHubBranchReview({ project }: { project: ActiveProjectContext }) {
  const [{ card: branch, fingerprint }, land] = await Promise.all([
    reviewBranchChanges(project),
    reviewLandRehearsal(project),
  ])
  const pullLink = await branchPullLink(project, branch)
  async function apply(form: FormData): Promise<BranchActionResult> {
    'use server'
    if (!branch.next || JSON.stringify(form.getAll('confirmation')) !== JSON.stringify([branch.next]))
      return { status: 'stale' }
    try {
      return await confirmBranchChange(project, fingerprint, form.get('confirmation'), () =>
        requireActiveProjectForMutation(project.id),
      )
    } catch {
      return { status: 'unknown' }
    }
  }
  return (
    <section className={surface} aria-labelledby="branch-review">
      <h2 id="branch-review" className="flex items-center gap-2 font-semibold">
        <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> Hosted branch review
      </h2>
      <BranchChanges card={branch} apply={apply} setupHref={withProjectScope(repositoryPath, project.id)}>
        {pullLink}
      </BranchChanges>
      <LandReviewCard initial={land} endpoint={withProjectScope('/api/authoring/land-review', project.id)} />
    </section>
  )
}

type Query = Record<string, string | string[] | undefined>

type Overview = NonNullable<Awaited<ReturnType<typeof readCollaborationChanges>>>

async function ReviewedOperation({
  projectId,
  operation,
  exact = false,
}: {
  projectId: string
  operation: Overview['active']
  exact?: boolean
}) {
  const review = operation ? await readCollaborationExchangeReview(projectId, operation.id) : null
  return (
    <ChangesControls
      key={projectId + ':' + operation?.id}
      projectId={projectId}
      operation={operation}
      review={review}
      exact={exact}
    />
  )
}

async function SelectedOperation({ query, projectId }: { query: Query; projectId: string }) {
  const selected =
    query.project === projectId && typeof query.operation === 'string'
      ? await readCollaborationOperation(projectId, query.operation)
      : null
  return selected ? (
    <ReviewedOperation projectId={projectId} operation={selected} exact />
  ) : (
    <p role="status" className="app-surface rounded-xl p-4 text-sm">
      This operation is unavailable for the selected project.
    </p>
  )
}

function OperationHistory({
  history,
  open,
  projectId,
}: {
  history: Overview['history']
  open: boolean
  projectId: string
}) {
  return (
    <details id="operation-history" open={open || undefined} className="min-w-0 rounded-lg border p-3">
      <summary className="app-focus cursor-pointer rounded text-sm font-medium">Recent operations</summary>
      {history.length ? (
        <ul className="mt-2 divide-y">
          {history.map(operation => (
            <li key={operation.id}>
              <Link
                prefetch={false}
                className="app-focus flex min-h-11 flex-wrap justify-between gap-x-3 rounded px-2 py-2 text-sm hover:bg-muted"
                href={withProjectScope(changesPath + '?' + new URLSearchParams({ operation: operation.id }), projectId)}
              >
                <span className="capitalize">
                  {operation.intent.toLowerCase()} · {operation.state.toLowerCase().replaceAll('_', ' ')}
                </span>
                <time className="text-muted-foreground" dateTime={operation.updatedAt.toISOString()}>
                  {operation.updatedAt.toLocaleString()}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">There are no repository operations yet.</p>
      )}
    </details>
  )
}

async function SyncSection({ projectId, openHistory }: { projectId: string; openHistory: boolean }) {
  const [overview, sync] = await Promise.all([
    readCollaborationChanges(projectId),
    readCollaborationSyncOverview(projectId),
  ])
  return (
    <section className={surface} aria-labelledby="repository-sync">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="repository-sync" className="flex items-center gap-2 font-semibold">
          <GitMerge className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          Sync
        </h2>
        <Link className={link} prefetch={false} href={withProjectScope(repositoryPath, projectId)}>
          Repository settings
        </Link>
      </div>
      {overview && sync ? (
        <>
          <SyncHeader projectId={projectId} overview={sync} operation={overview.active} />
          <ReviewedOperation projectId={projectId} operation={overview.active ?? overview.lastCompleted} />
          <OperationHistory history={overview.history} projectId={projectId} open={openHistory} />
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Connect a local checkout and tracked branch in Repository settings to share tests with your team.
        </p>
      )}
    </section>
  )
}

function PullSelection({ project, query }: { project: ActiveProjectContext; query: Query }) {
  return (
    <HostedCodeReview
      project={project}
      selection={{ number: query.pr, scope: query.project === project.id ? query.pullScope : undefined }}
    />
  )
}

async function LocalReview({ project, query }: { project: ActiveProjectContext; query: Query }) {
  const defaults = await readPersonalDefaults()
  const explicitView = query.view === 'staged' || query.view === 'working' ? query.view : undefined
  const defaultGroup =
    [query.group, query.snapshot, query.scenario, query.source].every(value => value === undefined) &&
    defaults.reviewGrouping === 'scenario'
  return (
    <>
      <LocalCodeReview
        project={project}
        view={
          explicitView ??
          (query.snapshot || query.source || query.scenario ? 'working' : defaults.reviewView) ??
          'working'
        }
        selection={{
          group: query.group === 'scenario' || defaultGroup,
          defaultGroup,
          revision: query.project === project.id ? query.snapshot : undefined,
          scenario: query.scenario,
          source: query.source,
        }}
      />
      <OpenPullReview project={project} />
    </>
  )
}

async function ReviewWorkspace({ project, query }: { project: ActiveProjectContext; query: Query }) {
  const hosted = query.review === 'github'
  const branchReviewAvailable =
    !hosted && project.canonicalPath && (await readGithubSetupPreference(project).catch(() => null))
  return (
    <>
      {!hosted && (
        <>
          <SyncSection projectId={project.id} openHistory={query.history === 'recent'} />
          <SavedProposalLinks project={project.id} />
          <LocalReview project={project} query={query} />
        </>
      )}
      {hosted ? (
        <>
          <SyncSection projectId={project.id} openHistory={query.history === 'recent'} />
          <GitHubBranchReview key={project.id} project={project} />
        </>
      ) : branchReviewAvailable ? (
        <Link className={link} prefetch={false} href={withProjectScope(changesPath + '?review=github', project.id)}>
          Review GitHub branch
        </Link>
      ) : null}
    </>
  )
}

function ChangesContent({ project, query }: { project: ActiveProjectContext; query: Query }) {
  if (query.operation !== undefined) return <SelectedOperation query={query} projectId={project.id} />
  if (query.pr !== undefined) return <PullSelection project={project} query={query} />
  return <ReviewWorkspace project={project} query={query} />
}

function changesBackLink(query: Query) {
  return query.operation !== undefined || query.review === 'github' || query.pr !== undefined
    ? { path: changesPath, label: 'Back to Changes' }
    : null
}

export default async function ChangesPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const back = changesBackLink(query)
  const primary =
    !back && !query.history && !query.view && !query.snapshot && !query.scenario && !query.group && !query.source
  const saved = primary ? await connection(project) : null
  return (
    <div className="min-w-0 max-w-5xl space-y-4 lg:has-[[data-scenario-conversation=true]]:max-w-6xl">
      {back && (
        <Link className={link} href={withProjectScope(back.path, project.id)}>
          {back.label}
        </Link>
      )}
      <header className="space-y-1">
        <PageHeader>Changes</PageHeader>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{project.displayName}</p>
      </header>
      {saved?.destination ? (
        <AutomationPublication key={project.id + saved.revision} projectId={project.id} connection={saved} />
      ) : (
        primary && (
          <Link className={link} href={withProjectScope(repositoryPath, project.id)}>
            Connect an automation repository
          </Link>
        )
      )}
      {!primary || project.canonicalPath || project.kind === 'LOCAL_WORKSPACE' ? (
        saved?.destination ? (
          <details className="space-y-4">
            <summary className="app-focus cursor-pointer rounded text-sm">Source checkout and team sync</summary>
            <ChangesContent project={project} query={query} />
          </details>
        ) : (
          <ChangesContent project={project} query={query} />
        )
      ) : null}
    </div>
  )
}
