'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { regressionRef, type RegressionPlan } from '@/lib/quality-journey/regression-scope'
import type { QualityJourneyRequirement } from '@/lib/quality-journey/requirement-values'
import { reviewJourneyRegressions } from './regression-actions'

type Review = { key: string; plan: RegressionPlan | null; selected: string[]; approved?: string[] }

export function useRegressionPlanning(
  projectId: string,
  brief: QualityJourneyRequirement,
  enabled: boolean,
  onDecision: () => void,
) {
  const { objective, includedScope, excludedScope } = brief
  const key =
    enabled && objective ? JSON.stringify({ projectId, brief: { objective, includedScope, excludedScope } }) : ''
  const [review, setReview] = useState<Review>()
  const pending = useRef<{ key: string; request: Promise<Review> } | undefined>(undefined)
  if (review && review.key !== key) setReview(undefined)
  const current = review?.key === key ? review : undefined
  function load(input: string) {
    if (pending.current?.key === input) return pending.current.request
    const request = reviewJourneyRegressions(JSON.parse(input))
      .catch(() => null)
      .then(plan => {
        const previous: string[] =
          JSON.parse(input).brief.includedScope?.filter((line: string) => regressionRef(line)) ?? []
        const selected = plan?.options.filter(o => previous.includes(o.scope)).map(o => o.scope) ?? []
        const result = { key: input, plan, selected }
        if (pending.current?.request === request) setReview(result)
        return result
      })
    pending.current = { key: input, request }
    return request
  }
  useEffect(() => {
    if (!key) return
    const timer = setTimeout(() => void load(key), 450)
    return () => {
      clearTimeout(timer)
      pending.current = undefined
    }
  }, [key])
  function change(patch: Partial<Review>) {
    if (!current) return
    setReview({ ...current, ...patch })
    onDecision()
  }
  const saved = includedScope?.some(line => regressionRef(line))
  const needsDecision = (value: Review) => !value.plan || !!value.plan.options.length || saved
  return {
    projectId,
    current,
    checking: !!key && !current,
    change,
    retry() {
      pending.current = undefined
      setReview(undefined)
      void load(key)
      onDecision()
    },
    async prepare() {
      if (!key) return []
      const result: Review = current ?? (await load(key))
      return needsDecision(result) ? result.approved : []
    },
    undecided: current && needsDecision(current) && !current.approved,
    saved,
  }
}

export function JourneyRegressionReview({
  review,
  disabled,
}: {
  review: ReturnType<typeof useRegressionPlanning>
  disabled: boolean
}) {
  const { current, change, checking, saved } = review
  if (checking)
    return (
      <p className="px-2 py-1 text-sm text-muted-foreground" role="status">
        Checking shared dependencies…
      </p>
    )
  if (!current) return null
  const { plan, selected, approved } = current
  if (plan && !plan.options.length && !saved)
    return plan.notice ? <p className="px-2 text-xs text-muted-foreground">{plan.notice}</p> : null
  if (approved)
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm">
        <div role="status">
          {approved.length
            ? 'Added to the plan · ' +
              plan?.options
                .filter(o => approved.includes(o.scope))
                .map(o => o.module + ' — ' + o.title)
                .join(', ')
            : 'Original scope only. No extra tests added.'}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => change({ approved: undefined })}
        >
          Review again
        </Button>
      </div>
    )
  return (
    <fieldset className="min-w-0 space-y-2 rounded-xl border bg-card p-4 text-sm" disabled={disabled}>
      <legend className="px-1 font-semibold">Additional regression coverage</legend>
      {plan?.options.length ? (
        <p>
          A shared dependency changed. Select the checks to include in your plan. Running tests requires separate
          approval.
        </p>
      ) : (
        <p>
          {plan
            ? 'The saved recommendations no longer match this brief.'
            : 'Could not check shared dependencies. Retry or keep your original scope.'}
        </p>
      )}
      {saved && <p>Review saved additions again before starting. Only selected tests will be included.</p>}
      <div className="max-h-64 space-y-2 overflow-auto">
        {plan?.options.map(o => (
          <div key={o.caseId} className="space-y-1 rounded-lg border bg-background p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <label className="flex min-w-0 items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={selected.includes(o.scope)}
                  onChange={e =>
                    change({
                      selected: e.target.checked ? [...selected, o.scope] : selected.filter(s => s !== o.scope),
                    })
                  }
                />
                {o.module} · {o.title}
              </label>
              <Link
                className="text-xs underline"
                href={workspaceRecordHref(review.projectId, { kind: 'TEST_CASE', id: o.caseId, title: o.title })}
                target="_blank"
                rel="noopener noreferrer"
              >
                Review test ↗
              </Link>
            </div>
            <details className="break-words text-xs text-muted-foreground">
              <summary className="cursor-pointer">
                Shared change · {o.path} · {o.commit.slice(0, 8)}
              </summary>
              <p className="mt-1">{o.from.join(' → ')}</p>
              <p>{o.to.join(' → ')}</p>
            </details>
          </div>
        ))}
      </div>
      {plan?.notice && <p className="text-xs text-muted-foreground">{plan.notice}</p>}
      <div className="flex flex-wrap gap-2">
        {plan?.options.length ? (
          <Button type="button" size="sm" disabled={!selected.length} onClick={() => change({ approved: selected })}>
            Include selected ({selected.length})
          </Button>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={() => change({ approved: [], selected: [] })}>
          Keep original scope
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={review.retry}>
          Refresh
        </Button>
      </div>
    </fieldset>
  )
}
