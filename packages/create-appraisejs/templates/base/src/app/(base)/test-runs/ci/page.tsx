import type { Metadata } from 'next'
import Link from 'next/link'
import { EntityHeader } from '@/components/data-state/entity-screen'
import { Button } from '@/components/ui/button'

import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { readActionsStatus } from '@/services/github-setup/actions-status'

export const metadata: Metadata = { title: 'GitHub Actions status' }

const messages = {
  unconnected: 'Connect this project’s repository in Integrations to check GitHub Actions.',
  offline: 'The AppraiseJS host could not reach GitHub. Check its network connection, then recheck.',
  unavailable: 'GitHub Actions status is unavailable. Check Actions read access and the GitHub CLI host, then recheck.',
  reconnect:
    'The GitHub CLI session could not be verified. Restore the saved account on the AppraiseJS host, then recheck.',
  'account-changed':
    'The active GitHub account differs from this project’s saved account. Open Repository to recheck the account.',
  'repository-changed': 'The GitHub repository or registered checkout differs from this project’s saved connection.',
  'not-registered':
    'Appraise Playwright is not registered in GitHub Actions. A setup draft alone does not register the workflow.',
  'stale-workflow':
    'The registered Appraise workflow is disabled, missing from the resolved revision, or differs from the canonical workflow.',
  'stale-revision':
    'The linked repository, workflow, branch or revision no longer matches the current connection. Check the current revision.',
  'mismatched-run':
    'GitHub did not return the exact run attempt for this repository, workflow and revision. No result link is available.',
}

const linkClass = 'app-focus rounded-md text-sm text-primary underline underline-offset-4'

type Query = Record<string, string | string[] | undefined>
type Status = Awaited<ReturnType<typeof readActionsStatus>>
type Observation = Extract<Status, { state: 'observed' }>
type Problem = Exclude<Status, Observation>['state']

const ciPath = '/test-runs/ci'
const scalar = (value: Query[string]) => (typeof value === 'string' ? value : undefined)

function ciLinks(projectId: string, query: Query) {
  const filter = query.filter === 'recentFailed' ? '?filter=recentFailed' : ''
  const projectHref = (path: string) => withProjectScope(path, projectId)
  const exact = (scope: string, run: number | string, attempt: number | string) => {
    const params = new URLSearchParams(filter)
    params.set('scope', scope)
    params.set('run', String(run))
    params.set('attempt', String(attempt))
    return projectHref(ciPath + '?' + params)
  }
  return { exact, projectHref, current: projectHref(ciPath + filter), runs: projectHref('/test-runs' + filter) }
}

type Links = ReturnType<typeof ciLinks>

function selectedHref(links: Links, query: Query) {
  const scope = scalar(query.scope)
  const run = scalar(query.run)
  const attempt = scalar(query.attempt)
  return scope && run && attempt ? links.exact(scope, run, attempt) : links.current
}

async function scopedStatus(project: Awaited<ReturnType<typeof requireActiveProject>>, query: Query): Promise<Status> {
  const { scope, run, attempt } = query
  const pinned = [scope, run, attempt].some(value => value !== undefined)
  if (Array.isArray(query.project) || (pinned && query.project !== project.id)) return { state: 'mismatched-run' }
  return readActionsStatus(project, { scope, run, attempt })
}

type StatusLink = { label: string; target: 'repository' | 'setup' | 'selected' | 'current' }

const repository: StatusLink = { label: 'Open Repository', target: 'repository' }
const setup: StatusLink = { label: 'Review workflow setup', target: 'setup' }
const recheck: StatusLink = { label: 'Recheck GitHub Actions', target: 'selected' }
const current: StatusLink = { label: 'Check current revision', target: 'current' }
const recovery: Record<Problem, StatusLink[]> = {
  unconnected: [repository],
  offline: [recheck],
  unavailable: [recheck],
  reconnect: [repository, recheck],
  'account-changed': [repository, current],
  'repository-changed': [repository, current],
  'not-registered': [setup, current],
  'stale-workflow': [setup, current],
  'stale-revision': [current],
  'mismatched-run': [current],
}

function StatusRecovery({ state, links, selected }: { state: Problem; links: Links; selected: string }) {
  const paths = {
    repository: links.projectHref('/collaboration/repository'),
    setup: links.projectHref('/collaboration/export-ci'),
    selected,
    current: links.current,
  }
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <p role="status">{messages[state]}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {recovery[state].map(item => (
          <a className={linkClass} href={paths[item.target]} key={item.label}>
            {item.label}
          </a>
        ))}
      </div>
    </div>
  )
}

function ResolvedWorkflow({ status }: { status: Observation }) {
  return (
    <>
      <dl className="grid min-w-0 gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
        <dt className="text-muted-foreground">Repository</dt>
        <dd className="[overflow-wrap:anywhere]">{status.repository}</dd>
        <dt className="text-muted-foreground">Workflow</dt>
        <dd>Appraise Playwright</dd>
        <dt className="text-muted-foreground">Configured branch</dt>
        <dd className="[overflow-wrap:anywhere]">{status.branch}</dd>
      </dl>
      <details className="text-sm">
        <summary className="app-focus cursor-pointer">Resolved revision</summary>
        <p className="mt-1 font-mono [overflow-wrap:anywhere]">{status.revision}</p>
      </details>
    </>
  )
}

function ExactRun({
  item,
  status,
  links,
}: {
  item: NonNullable<Observation['exact']>
  status: Observation
  links: Links
}) {
  return (
    <div className="space-y-2 border-t pt-3">
      <p role="status" className="font-medium">
        {item.status}
      </p>
      <p className="text-sm text-muted-foreground">
        Run {item.id} · Attempt {item.attempt}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <a
          className={linkClass}
          href={`https://github.com/${status.repository}/actions/runs/${item.id}/attempts/${item.attempt}`}
        >
          Open exact attempt on GitHub
        </a>
        {item.attempt > 1 && (
          <Link className={linkClass} prefetch={false} href={links.exact(status.scope, item.id, item.attempt - 1)}>
            Previous attempt
          </Link>
        )}
      </div>
    </div>
  )
}

function CurrentRuns({ status, links }: { status: Observation; links: Links }) {
  if (status.runs.length === 0) return <p role="status">No manual Appraise workflow run was found for this revision.</p>
  return (
    <ul className="space-y-2 border-t pt-3">
      {status.runs.length > 1 && <li className="text-sm">Multiple runs match this revision. Choose an attempt.</li>}
      {status.runs.map(item => (
        <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm" key={item.id}>
          <Link className={linkClass} prefetch={false} href={links.exact(status.scope, item.id, item.attempt)}>
            Run {item.id} · Attempt {item.attempt}
          </Link>
          <span>{item.status}</span>
        </li>
      ))}
    </ul>
  )
}

function StatusSummary({ status, links, selected }: { status: Observation; links: Links; selected: string }) {
  return (
    <div className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
      <ResolvedWorkflow status={status} />
      {status.exact ? (
        <ExactRun item={status.exact} status={status} links={links} />
      ) : (
        <CurrentRuns status={status} links={links} />
      )}
      <p className="text-sm text-muted-foreground">
        GitHub reports the status of this manually dispatched workflow. Test reports and artifacts require separate
        verification.
      </p>
      {status.exact && (
        <a className={linkClass + ' mr-4'} href={selected}>
          Recheck this attempt
        </a>
      )}
      <a className={linkClass} href={links.current}>
        Check current revision
      </a>
    </div>
  )
}

export default async function GitHubActionsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams
  const project = await requireActiveProject(scalar(query.project))
  const status = await scopedStatus(project, query)
  const links = ciLinks(project.id, query)
  const selected = selectedHref(links, query)

  return (
    <section className="min-w-0 space-y-4" aria-labelledby="github-actions-heading">
      <EntityHeader
        title={<span id="github-actions-heading">GitHub Actions status</span>}
        context={project.displayName}
        back={{ label: 'Back to Test Runs', href: links.runs }}
      >
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link prefetch={false} href={links.projectHref('/collaboration/export-ci')} />}
        >
          Export &amp; CI
        </Button>
      </EntityHeader>
      {status.state === 'observed' ? (
        <StatusSummary status={status} links={links} selected={selected} />
      ) : (
        <StatusRecovery state={status.state} links={links} selected={selected} />
      )}
      <p className="text-sm text-muted-foreground">Starting GitHub Actions runs from AppraiseJS is unavailable.</p>
    </section>
  )
}
