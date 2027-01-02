'use client'

import { useState, useTransition, useEffect } from 'react'
import Link from 'next/link'
import { CheckCircle2, GitBranch, GitCommitHorizontal, RefreshCw, Settings2 } from 'lucide-react'
import { previewAutomation, publishAutomation } from '@/actions/automation-repository/actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { withProjectScope } from '@/lib/project-scope'
import type { Connection, PublicationReview } from '@/services/automation-repository/types'

import { PublicationDetails } from './publication-review'
const muted = 'text-sm leading-6 text-muted-foreground'

export function AutomationPublication({ projectId, connection }: { projectId: string; connection: Connection }) {
  const [attempt, reload] = useState(0)
  const [review, setReview] = useState<PublicationReview>()
  const [message, setMessage] = useState('Update AppraiseJS automation')
  const [error, setError] = useState('')
  const [busy, begin] = useTransition()
  const target = connection.destination
  useEffect(() => {
    let active = true
    previewAutomation(projectId, connection.revision)
      .then(result => {
        if (!active) return
        if (result.success) setReview(result.data)
        else setError(result.error)
      })
      .catch(() => {
        if (active) setError('Unable to compare files. Try refreshing.')
      })
    return () => {
      active = false
    }
  }, [projectId, connection.revision, attempt])
  if (!target) return null
  const github = target.kind === 'github'
  function refresh() {
    setReview(undefined)
    setError('')
    reload(n => n + 1)
  }
  function commit() {
    if (!review?.changeCount || busy) return
    setError('')
    begin(async () => {
      try {
        const result = await publishAutomation(projectId, connection.revision, review.fingerprint, message)
        if (!result.success) {
          setError(result.error)
          setReview(undefined)
        }
      } catch {
        setError('Could not confirm the commit. Refresh before retrying.')
        setReview(undefined)
      }
    })
  }
  return (
    <section className="min-w-0 space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              className="app-focus flex min-w-0 items-center gap-2 break-all font-medium hover:underline"
              href={withProjectScope('/collaboration/repository', projectId)}
              title="Repository settings"
            >
              {target.repository}
              <Settings2 className="size-3.5 shrink-0 text-muted-foreground" />
            </Link>
            <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 font-mono text-xs">
              <GitBranch className="size-3.5" />
              {target.branch}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="break-all">{target.directory ? target.directory + '/' : 'Repository root'}</span>
            {connection.commit && (
              <>
                <GitCommitHorizontal className="size-4" />
                <span className="sr-only">Last automation commit</span>
                {github ? (
                  <a
                    className="app-focus hover:underline"
                    href={'https://github.com/' + target.repository + '/commit/' + connection.commit}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {connection.commit.slice(0, 8)}
                  </a>
                ) : (
                  connection.commit.slice(0, 8)
                )}
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {review?.changeCount === 0 && (
            <span role="status" className="mr-2 inline-flex items-center gap-1.5 text-sm text-success">
              <CheckCircle2 className="size-4" />
              Up to date
            </span>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || (!review && !error)}
            onClick={refresh}
            aria-label="Refresh changes"
            title="Refresh changes"
          >
            <RefreshCw className={!review && !error ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>
      {review && review.changeCount > 0 && (
        <div className="min-w-0">
          <PublicationDetails key={review.fingerprint} review={review} />
          {review.changeCount > 0 && (
            <fieldset disabled={busy} className="mt-4 min-w-0 space-y-3 border-t pt-4">
              {review.scenarios.some(s => s.changesData) && <p>Some tests can change site data when run.</p>}
              <label className="grid gap-2">
                Commit message
                <Input maxLength={200} value={message} onChange={e => setMessage(e.target.value)} />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-lg text-xs leading-5 text-muted-foreground">
                  {github
                    ? 'Commits directly to ' + target.branch + ' and may trigger workflows.'
                    : 'This commit stays local until you push it.'}{' '}
                  Check for sensitive values before sharing.
                </p>
                <Button onClick={commit} disabled={busy || !message.trim()}>
                  {busy ? 'Committing…' : github ? 'Commit and push to GitHub' : 'Commit to local Git'}
                </Button>
              </div>
            </fieldset>
          )}
        </div>
      )}
      {!review && !error && (
        <p role="status" className={muted}>
          Comparing tests and project files…
        </p>
      )}
      {error && (
        <div role="alert" className="space-y-3">
          <p className="text-danger">{error}</p>
          <Button variant="outline" onClick={refresh}>
            Review files
          </Button>
        </div>
      )}
    </section>
  )
}
