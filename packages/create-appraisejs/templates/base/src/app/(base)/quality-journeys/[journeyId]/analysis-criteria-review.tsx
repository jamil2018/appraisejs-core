'use client'

import { CornerDownRight, PencilLine } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { behaviorTypes } from '@/lib/quality-journey/behavior-cases'
import type { AnalysisRevisionView } from './quality-journey-view-model'

export type CriteriaFeedback = Record<string, string>
export { formatAnalysisFeedback } from '@/lib/quality-journey/analysis-feedback'

function DocumentList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null
  return (
    <section>
      <h3 className="text-sm font-semibold">{title}</h3>
      {items.length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
          {items.map((item, index) => (
            <li key={`${index}:${item}`}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">None recorded.</p>
      )}
    </section>
  )
}

function groupCriteria(rows: AnalysisRevisionView['obligations']) {
  const groups = new Map<string, typeof rows>(behaviorTypes.map(type => [type, []]))
  const other: typeof rows = []
  for (const row of rows) {
    const group = groups.get(row.caseType ?? '') ?? other
    group.push(row)
  }
  let start = 1
  const sections = []
  for (const [type, items] of groups) {
    if (!items.length) continue
    sections.push({ title: type[0] + type.slice(1).toLowerCase(), items, start })
    start += items.length
  }
  if (other.length) sections.push({ title: sections.length ? 'Other' : '', items: other, start })
  return sections
}

export function AnalysisCriteriaReview({
  compact,
  analysis,
  previous,
  previousFeedback = {},
  feedback,
  onFeedbackChange,
  onSendChange,
  editable,
  isPending,
  reviewAction,
}: {
  analysis: AnalysisRevisionView
  previous?: AnalysisRevisionView
  previousFeedback?: CriteriaFeedback
  feedback: CriteriaFeedback
  onFeedbackChange: (key: string, value: string) => void
  onSendChange: (key: string) => void
  editable: boolean
  isPending: boolean
  compact?: boolean
  reviewAction?: ReactNode
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const priorRequirements = new Map(previous?.requirements.map(row => [row.requirementId, row]))
  const priorObligations = new Map(previous?.obligations.map(row => [row.obligationId, row]))
  function criterion(
    kind: 'requirement' | 'obligation',
    id: string,
    statement: string,
    signals?: string[],
    caseType?: string,
    searchCase?: string,
  ) {
    const key = `${kind}:${id}`
    const prior = kind === 'requirement' ? priorRequirements.get(id) : priorObligations.get(id)
    const changed =
      prior &&
      (prior.statement !== statement ||
        ('acceptanceSignals' in prior &&
          (prior.caseType !== caseType ||
            prior.searchCase !== searchCase ||
            JSON.stringify(prior.acceptanceSignals) !== JSON.stringify(signals))))
    return (
      <li className="space-y-2 [overflow-wrap:anywhere]" key={key}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <p className="min-w-0 text-sm font-medium leading-6">{statement}</p>
              {previous && (!prior || changed) ? <Badge variant="outline">{!prior ? 'Added' : 'Changed'}</Badge> : null}
            </div>
            {signals?.length ? (
              <ul aria-label="Expected results" className="mt-1 space-y-1 text-sm leading-5 text-muted-foreground">
                {signals.map((signal, index) => (
                  <li key={index} className="flex items-start gap-2">
                    <CornerDownRight aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                    <span>{signal}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          {editable ? (
            <Button
              type="button"
              variant="ghost"
              className="-mt-1 shrink-0 gap-1.5 px-2"
              title="Request change"
              size="sm"
              aria-label={`Request change: ${statement}`}
              disabled={isPending}
              onClick={() => setEditing(key)}
            >
              <PencilLine aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {changed ? (
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">Previous wording</summary>
            <p className="mt-2">{prior.statement}</p>
            {'acceptanceSignals' in prior ? (
              <ul className="mt-2 list-disc pl-5">
                {prior.acceptanceSignals.map((signal, index) => (
                  <li key={index}>{signal}</li>
                ))}
              </ul>
            ) : null}
          </details>
        ) : null}
        {previousFeedback[key] ? (
          <p className="border-l-2 border-primary/30 pl-3 text-sm text-muted-foreground">
            Your previous feedback: {previousFeedback[key]}
          </p>
        ) : null}
        {feedback[key] && editing !== key ? (
          <p className="text-sm text-muted-foreground">Requested change: {feedback[key]}</p>
        ) : null}
        {editable && editing === key ? (
          <div className="space-y-2 border-t border-border/40 pt-3 motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1">
            <Label className="text-xs text-muted-foreground" htmlFor={`feedback-${key}`}>
              Your requested change
            </Label>
            <Textarea
              disabled={isPending}
              id={`feedback-${key}`}
              value={feedback[key] ?? ''}
              onChange={event => onFeedbackChange(key, event.target.value)}
              placeholder="Describe the change needed for this item."
            />
            <Button
              type="button"
              size="sm"
              disabled={isPending || !feedback[key]?.trim()}
              onClick={() => onSendChange(key)}
            >
              {!isPending && <PencilLine aria-hidden="true" />}
              {isPending ? 'Sending…' : 'Send change'}
            </Button>
          </div>
        ) : null}
      </li>
    )
  }
  const removedRequirements =
    previous?.requirements.filter(
      row => !analysis.requirements.some(current => current.requirementId === row.requirementId),
    ) ?? []
  const removedObligations =
    previous?.obligations.filter(
      row => !analysis.obligations.some(current => current.obligationId === row.obligationId),
    ) ?? []
  // A requirement that repeats a criterion adds nothing to read. The rest stay in Details.
  const criteriaText = new Set(analysis.obligations.map(row => row.statement.trim()))
  const requirements = analysis.requirements.filter(row => !criteriaText.has(row.statement.trim()))
  const requirementsChanged = Boolean(
    previous && requirements.some(row => priorRequirements.get(row.requirementId)?.statement !== row.statement),
  )
  const requirementList = requirements.length ? (
    <section aria-label="Requirements review">
      <h3 className="mb-3 text-sm font-semibold">Requirements</h3>
      <ul className="space-y-3">
        {requirements.map(row => criterion('requirement', row.requirementId, row.statement))}
      </ul>
    </section>
  ) : null
  const showRequirements = requirementsChanged || !analysis.obligations.length
  const criteria = (
    <>
      {analysis.obligations.length ? (
        <section aria-label="Acceptance criteria review" className="space-y-6">
          {groupCriteria(analysis.obligations).map(({ title, items, start }) => (
            <div key={title} className="space-y-3">
              {title && (
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold">{title}</h3>
                  <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground">
                    ({items.length})
                  </span>
                  <div className="ms-1 h-px flex-1 bg-border" />
                </div>
              )}
              <ol
                aria-label={title || undefined}
                start={start}
                className="list-decimal space-y-4 ps-6 marker:text-sm marker:font-medium marker:text-muted-foreground"
              >
                {items.map(row =>
                  criterion(
                    'obligation',
                    row.obligationId,
                    row.statement,
                    row.acceptanceSignals,
                    row.caseType,
                    row.searchCase,
                  ),
                )}
              </ol>
            </div>
          ))}
        </section>
      ) : null}
      {analysis.risks.length > 0 && <DocumentList title="Risks" items={analysis.risks} />}
      {showRequirements && requirementList}
      {removedRequirements.length || removedObligations.length ? (
        <DocumentList
          title="Removed from this version"
          items={[...removedRequirements, ...removedObligations].map(row => row.statement)}
        />
      ) : null}
    </>
  )
  const details = (
    <details className="text-muted-foreground">
      <summary className="app-focus w-fit cursor-pointer rounded text-xs">Details</summary>
      <div className="mt-4 space-y-5 text-foreground">
        {!showRequirements && requirementList}
        <DocumentList title="Objectives" items={analysis.objectives} />
        <DocumentList title="In scope" items={analysis.scope.included} />
        <DocumentList title="Constraints" items={analysis.constraints} />
        <DocumentList title="Assumptions" items={analysis.assumptions} />
        <DocumentList title="How we will know it works" items={analysis.acceptanceSignals} />
      </div>
    </details>
  )
  return (
    <Card className="journey-chat-surface">
      <CardHeader className="p-4 pb-3">
        <CardTitle className="text-base">
          <h2 className="app-focus w-fit rounded-md" tabIndex={-1}>
            Acceptance criteria
          </h2>
        </CardTitle>
        {(compact || previous) && (
          <CardDescription>
            {compact
              ? `Revision ${analysis.revision} · Ready for review`
              : `Changes since version ${previous?.revision} are marked.`}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-5 p-4 pt-0">
        {compact ? (
          <details key={analysis.analysisRevisionId} className="space-y-4">
            <summary className="cursor-pointer text-sm font-medium">
              Review criteria ({analysis.obligations.length})
            </summary>
            {criteria}
          </details>
        ) : (
          criteria
        )}
        {/* Appraise doesn't compare the criteria with these lines, so keep them in view where a person approves. */}
        <DocumentList title="Excluded" items={analysis.scope.excluded} />
        {reviewAction}
        {details}
      </CardContent>
    </Card>
  )
}
