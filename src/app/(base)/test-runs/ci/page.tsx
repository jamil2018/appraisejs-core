import type { Metadata } from 'next'
import Link from 'next/link'

import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { readActionsStatus } from '@/services/github-setup/actions-status'

export const metadata: Metadata = { title: 'Appraise | GitHub Actions status' }

const messages = {
  unconnected: 'Connect this project’s repository in Integrations to check GitHub Actions.',
  unavailable: 'GitHub Actions status is unavailable. Check Actions read access and the GitHub CLI host, then recheck.',
  reconnect:
    'The GitHub CLI session could not be verified. Restore the saved account on the AppraiseJS host, then recheck.',
  'account-changed':
    'The active GitHub account differs from this project’s saved account. Review GitHub setup in Integrations.',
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

export default async function GitHubActionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const { scope, run, attempt } = query
  const status = Array.isArray(query.project)
    ? { state: 'mismatched-run' as const }
    : await readActionsStatus(project, { scope, run, attempt })
  const scoped = (url: string) => withProjectScope(url, project.id)
  const current = scoped('/test-runs/ci')
  const runs = scoped(query.filter === 'recentFailed' ? '/test-runs?filter=recentFailed' : '/test-runs')
  const integrations = scoped('/collaboration/github')
  const isFiltered = query.filter === 'recentFailed'
  function exactLink(binding: string, id: number, attempt: number) {
    const params = new URLSearchParams({ scope: binding, run: String(id), attempt: String(attempt) })
    if (isFiltered) params.set('filter', 'recentFailed')
    return scoped('/test-runs/ci?' + params)
  }
  const currentLink = isFiltered ? scoped('/test-runs/ci?filter=recentFailed') : current

  return (
    <section className="min-w-0 space-y-4" aria-labelledby="github-actions-heading">
      <Link className={linkClass} href={runs}>
        Back to Test Runs
      </Link>
      <h1 className="text-2xl font-semibold" id="github-actions-heading">
        GitHub Actions status
      </h1>
      <p className="wrap-anywhere text-sm text-muted-foreground">{project.displayName}</p>
      {status.state !== 'observed' ? (
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <p>{messages[status.state]}</p>
          {[
            'unconnected',
            'unavailable',
            'reconnect',
            'account-changed',
            'repository-changed',
            'not-registered',
            'stale-workflow',
          ].includes(status.state) ? (
            <Link className={linkClass} href={integrations}>
              GitHub setup in Integrations
            </Link>
          ) : (
            <a className={linkClass} href={currentLink}>
              Check current revision
            </a>
          )}
        </div>
      ) : (
        <div className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
          <dl className="grid min-w-0 gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
            <dt className="text-muted-foreground">Repository</dt>
            <dd className="wrap-anywhere">{status.repository}</dd>
            <dt className="text-muted-foreground">Workflow</dt>
            <dd>Appraise Playwright</dd>
            <dt className="text-muted-foreground">Configured branch</dt>
            <dd className="wrap-anywhere">{status.branch}</dd>
          </dl>
          <details className="text-sm">
            <summary className="app-focus cursor-pointer">Resolved revision</summary>
            <p className="wrap-anywhere mt-1 font-mono">{status.revision}</p>
          </details>
          {status.exact ? (
            <div className="space-y-2 border-t pt-3">
              <p className="font-medium">{status.exact.status}</p>
              <p className="text-sm text-muted-foreground">
                Run {status.exact.id} · Attempt {status.exact.attempt}
              </p>
              <a
                className={linkClass}
                href={`https://github.com/${status.repository}/actions/runs/${status.exact.id}/attempts/${status.exact.attempt}`}
              >
                Open exact attempt on GitHub
              </a>
            </div>
          ) : status.runs.length === 0 ? (
            <p>No manual Appraise workflow run was found for this revision.</p>
          ) : (
            <ul className="space-y-2 border-t pt-3">
              {status.runs.length > 1 && (
                <li className="text-sm">Multiple runs match this revision. Choose an attempt.</li>
              )}
              {status.runs.map(item => (
                <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm" key={item.id}>
                  <Link className={linkClass} prefetch={false} href={exactLink(status.scope, item.id, item.attempt)}>
                    Run {item.id} · Attempt {item.attempt}
                  </Link>
                  <span>{item.status}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-muted-foreground">
            Status reported by GitHub. AppraiseJS has not verified a test report or artifacts for this attempt.
          </p>
          <a className={linkClass} href={currentLink}>
            Check current revision
          </a>
        </div>
      )}
      <p className="text-sm text-muted-foreground">Starting GitHub Actions runs from AppraiseJS is unavailable.</p>
    </section>
  )
}
