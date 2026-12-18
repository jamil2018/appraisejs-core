'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { decideCoverageReview } from '@/actions/conversation/coverage-review-actions'
import { Button } from '@/components/ui/button'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import type { CoverageReviewData } from '@/services/reconciliation/coverage-review'

type Props = { projectId: string; review: CoverageReviewData }

export function CoverageReview({ projectId, review }: Props) {
  const affected = review.history?.filter(row => row.affected) ?? []
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  function decide(hash: string, decision: 'KEEP' | 'ARCHIVE' | 'SUPERSEDE') {
    startTransition(async () => {
      setError(null)
      try {
        const result = await decideCoverageReview({ projectId, hash, decision })
        if (!result.success) {
          setError(result.error ?? 'Appraise could not save this decision. Refresh and try again.')
          return
        }
        setConfirming(null)
        router.refresh()
      } catch {
        setError('Appraise could not confirm this decision. Refresh and check the older test before retrying.')
      }
    })
  }

  return (
    <section
      aria-labelledby="coverage-review-title"
      className="rounded-xl border border-border bg-card p-4 text-foreground"
    >
      <div className="space-y-1">
        <h2 id="coverage-review-title" className="text-base font-semibold">
          Coverage review
        </h2>
        <p className="text-sm text-muted-foreground">{review.repository}</p>
        <p className="text-sm text-muted-foreground">{review.notice}</p>
        {review.pairs.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Confirmed replacements retain both tests and their project as history. Keep both leaves the tests unchanged.
          </p>
        )}
      </div>
      {affected.length > 0 && (
        <div className="mt-3 rounded-lg bg-muted p-3 text-sm">
          <h3 className="font-semibold">Suggested retests ({affected.length})</h3>
          <ul className="mt-1 space-y-1">
            {affected.map(row => (
              <li key={row.id}>
                {row.module} ·{' '}
                <Link
                  className="underline"
                  href={workspaceRecordHref(projectId, { kind: 'TEST_CASE', id: row.id, title: row.title })}
                >
                  {row.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {review.history?.map(row => {
        const matches = row.changes.filter(change => change.matched)
        const other = row.changes.filter(change => !change.matched)
        const list = (changes: typeof matches) => (
          <ul className="my-2 space-y-1">
            {changes.map(change => (
              <li className="break-all" key={[change.commit, change.kind, change.path].join(':')}>
                <code>{change.commit.slice(0, 8)}</code> ·{' '}
                {change.kind === 'D' ? 'Removed' : change.kind === 'A' ? 'Added' : 'Changed'} {change.path}{' '}
                <span className="font-mono text-xs">{change.stats}</span>
                {change.reason && <p className="break-words text-xs text-muted-foreground">{change.reason}</p>}
              </li>
            ))}
          </ul>
        )
        return (
          <details
            key={row.id}
            className="mt-3 rounded-lg border p-3 text-sm"
            open={review.history?.length === 1 || (row.affected && affected.length <= 3)}
          >
            <summary className="cursor-pointer font-medium">
              {row.module} · {row.title} · {matches.length} possible {matches.length === 1 ? 'match' : 'matches'}
            </summary>
            <p className="mt-2 text-muted-foreground">
              {row.summary}{' '}
              {row.runId && (
                <Link
                  className="underline"
                  href={workspaceRecordHref(projectId, { kind: 'TEST_RUN', id: row.runId, title: row.title })}
                >
                  View run
                </Link>
              )}
            </p>
            {list(matches)}
            {other.length > 0 && (
              <details className="mt-2">
                <summary className="cursor-pointer">Other changes in this range ({other.length})</summary>
                {list(other)}
              </details>
            )}
          </details>
        )
      })}
      {review.pairs.length ? (
        <ul className="mt-4 space-y-3" aria-label="Suggested superseded tests">
          {review.pairs.map(pair => (
            <li key={pair.hash} className="rounded-lg border border-border bg-background p-3 text-sm">
              <p className="font-medium">{pair.module}</p>
              <p className="mt-1 text-muted-foreground">{pair.reason}</p>
              <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span>Older test</span>
                <Link
                  className="app-focus underline underline-offset-2"
                  href={workspaceRecordHref(projectId, {
                    kind: 'TEST_CASE',
                    id: pair.older.id,
                    title: pair.older.title,
                  })}
                >
                  {pair.older.title}
                  {pair.older.detail && (
                    <span className="block text-xs text-muted-foreground">{pair.older.detail}</span>
                  )}
                </Link>
                <span aria-hidden="true">→</span>
                <span>Replacement</span>
                <Link
                  className="app-focus underline underline-offset-2"
                  href={workspaceRecordHref(projectId, {
                    kind: 'TEST_CASE',
                    id: pair.replacement.id,
                    title: pair.replacement.title,
                  })}
                >
                  {pair.replacement.title}
                  {pair.replacement.detail && (
                    <span className="block text-xs text-muted-foreground">{pair.replacement.detail}</span>
                  )}
                </Link>
              </div>
              {pair.blocked ? (
                <p className="mt-2 text-amber-600 dark:text-amber-400">
                  {pair.blocked}
                  {pair.coverageOnly
                    ? ' Marking it superseded only changes coverage recommendations. The saved test stays active.'
                    : ''}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => decide(pair.hash, 'KEEP')}
                >
                  Keep both
                </Button>
                {pair.coverageOnly && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => decide(pair.hash, 'SUPERSEDE')}
                  >
                    Mark superseded in coverage
                  </Button>
                )}
                {!pair.blocked &&
                  (confirming === pair.hash ? (
                    <>
                      <span className="self-center text-xs text-muted-foreground">
                        Archive the older test? Historical runs stay available.
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={pending}
                        onClick={() => decide(pair.hash, 'ARCHIVE')}
                      >
                        Confirm archive
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => setConfirming(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => setConfirming(pair.hash)}
                    >
                      Archive older test
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">No superseded tests need a decision.</p>
      )}
      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  )
}
