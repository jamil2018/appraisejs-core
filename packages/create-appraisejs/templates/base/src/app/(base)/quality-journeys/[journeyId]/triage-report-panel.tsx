'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'

import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/ui/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import type { QualityJourneyTriageReport } from '@/lib/quality-journey'

import { qualityJourneyTriageReviewAction } from './triage-report-actions'

type TriageInput = {
  executionCycleId: string
  cycleId: string
  scenarios: Array<{ artifactId: string; revisionId: string; contentHash: string }>
  runs: Array<{
    testRunId: string
    runId: string
    evidenceReceiptId: string
    receiptHash: string
    scenarioRevisionId: string
    evidence: { result?: string; status?: string; evidenceHealth?: string }
  }>
}
type Triage = {
  assignments: Array<{
    id: string
    workItemId: string
    executionCycleId: string
    inputHash: string
    input: TriageInput
  }>
  reports: Array<{
    id: string
    contentHash: string
    report: QualityJourneyTriageReport
    gaps?: import('@/lib/quality-journey/requirement-coverage').CoverageGap[]
    review: null | { kind: string; feedback: string; successorCycleId: string | null }
  }>
  activeReportRevisionId: string | null
}

const actionId = (prefix: string) => `${prefix}:${crypto.randomUUID()}`

function AssignmentEvidence({ assignments }: { assignments: Triage['assignments'] }) {
  if (!assignments.length) return null
  return (
    <details className="space-y-3" aria-label="Exact triage evidence inputs">
      <summary className="cursor-pointer text-sm font-semibold">Technical details and sealed evidence</summary>
      <div className="mt-3 space-y-3">
        {assignments.map(assignment => (
          <article className="rounded-lg border p-3 text-sm" key={assignment.id}>
            <p className="font-mono text-xs text-muted-foreground">
              Assignment {assignment.workItemId} · cycle {assignment.executionCycleId}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">Input hash: {assignment.inputHash}</p>
            <ul className="mt-2 space-y-1 text-xs">
              {assignment.input.runs.map(run => (
                <li key={run.scenarioRevisionId}>
                  Run {run.runId} · TestRun {run.testRunId} · scenario {run.scenarioRevisionId} · sealed receipt{' '}
                  {run.evidenceReceiptId} ({run.receiptHash}) · outcome{' '}
                  {run.evidence.result ?? run.evidence.status ?? 'unknown'}
                  {run.evidence.evidenceHealth ? ` · evidence ${run.evidence.evidenceHealth}` : ''}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">
              Approved scenarios:{' '}
              {assignment.input.scenarios
                .map(scenario => `${scenario.revisionId} (${scenario.contentHash})`)
                .join(', ')}
            </p>
          </article>
        ))}
      </div>
    </details>
  )
}

function FindingList({
  report,
  projectId,
}: {
  report: Pick<QualityJourneyTriageReport, 'findings'>
  projectId?: string
}) {
  if (!report.findings.length) return null
  return (
    <section className="space-y-3" aria-label="Attributed findings">
      <h3 className="text-sm font-semibold">Findings</h3>
      <ul className="space-y-3">
        {report.findings.map(finding => (
          <li className="rounded-md border p-3 text-sm" key={finding.findingId}>
            <p className="font-medium">{finding.rationale}</p>
            <details>
              <summary className="cursor-pointer text-sm">View evidence</summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge className="max-w-full break-all" variant="outline">
                  {finding.kind}
                </Badge>
                <Badge variant="secondary">{finding.confidence}</Badge>
                {finding.unresolved ? <StatusBadge label="Unresolved" tone="warning" /> : null}
                <span className="font-mono text-xs">{finding.testRunId}</span>
              </div>
              <Link
                className="text-sm underline"
                href={`/test-runs/${encodeURIComponent(finding.testRunId)}${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`}
              >
                Open test run
              </Link>
              <p className="mt-1 text-xs text-muted-foreground">
                Evidence {finding.evidenceReceiptId} · scenario {finding.scenarioRevisionId} · requirements{' '}
                {finding.requirementIds.join(', ') || 'none'}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Observation: {finding.postmortem.observation} Expected: {finding.postmortem.expectedBehavior}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Causal analysis: {finding.postmortem.causalAnalysis} Next: {finding.postmortem.nextAction}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Competing hypotheses:{' '}
                {finding.competingHypotheses.length ? finding.competingHypotheses.join('; ') : 'None recorded.'}
              </p>
            </details>
          </li>
        ))}
      </ul>
    </section>
  )
}

function CoverageList({ report, projectId }: { report: QualityJourneyTriageReport; projectId?: string }) {
  return (
    <section className="space-y-2" aria-label="Requirement coverage">
      <h3 className="text-sm font-semibold">Coverage</h3>
      <ul className="space-y-2 text-sm">
        {report.coverage.map(item => (
          <li className="rounded-lg border p-3" key={item.requirementId}>
            <StatusBadge
              label={item.outcome}
              tone={item.outcome === 'PASSED' ? 'success' : item.outcome === 'FAILED' ? 'danger' : 'warning'}
            />{' '}
            <span className="font-mono text-xs">{item.requirementId}</span>
            <p className="mt-1 text-xs text-muted-foreground">{item.rationale}</p>
            {item.testRunIds.map((testRunId, index) => (
              <Link
                key={testRunId}
                className="mr-3 inline-block text-sm underline"
                href={`/test-runs/${encodeURIComponent(testRunId)}${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`}
              >
                View test evidence{item.testRunIds.length > 1 ? ` ${index + 1}` : ''}
              </Link>
            ))}
          </li>
        ))}
      </ul>
    </section>
  )
}

function RemediationScope({
  remediation,
  children,
}: {
  remediation: NonNullable<QualityJourneyTriageReport['remediation']>
  children?: React.ReactNode
}) {
  return (
    <section className="space-y-2 rounded-lg border p-3 text-sm" aria-label="Proposed remediation scope">
      <h3 className="font-semibold">Proposed test correction</h3>
      <p>{remediation.scope}</p>
      {children}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Correction details</summary>
        <p className="mt-1">Findings: {remediation.findingIds.join(', ')}</p>
        <p>Scenario revisions: {remediation.scenarioRevisionIds.join(', ')}</p>
      </details>
    </section>
  )
}

type ReportRevisionProps = {
  projectId?: string
  item: Triage['reports'][number]
  active: boolean
  journeyId: string
  stage: string
  stateHash: string
}

function ReportReviewControls({
  item,
  journeyId,
  stateHash,
}: Pick<ReportRevisionProps, 'item' | 'journeyId' | 'stateHash'>) {
  const { refresh } = useRouter()
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const ids = useRef({ revision: actionId('report-revision'), approve: actionId('report-remediation') })
  function submit(kind: 'revision' | 'approve') {
    if (kind === 'revision' && !feedback.trim()) return
    setError(null)
    startTransition(async () => {
      const response = await qualityJourneyTriageReviewAction(kind, {
        journeyId,
        reportRevisionId: item.report.reportRevisionId,
        expectedReportHash: item.contentHash,
        expectedStateHash: stateHash,
        idempotencyKey: kind === 'revision' ? ids.current.revision : ids.current.approve,
        ...(kind === 'revision' ? { feedback: feedback.trim() } : {}),
      })
      if (!response.success) {
        const message = response.error ?? 'Unable to record the report review.'
        setError(message)
        toast({ title: 'Report review failed', description: message, variant: 'destructive' })
        return
      }
      toast({
        title: kind === 'revision' ? 'Report revision requested' : 'Test correction approved',
        description:
          kind === 'revision'
            ? 'A fresh Triager assignment will receive the full-report feedback.'
            : 'Appraise will prepare the correction. Running it requires separate permission.',
      })
      refresh()
    })
  }

  return (
    <section className="space-y-3" aria-label="Full report review controls">
      {item.report.remediation ? (
        <RemediationScope remediation={item.report.remediation}>
          <p>
            Each selected test gets a separately numbered correction in its own suite in the original module. The
            original tests and evidence stay unchanged.
          </p>
          <Button disabled={isPending} onClick={() => submit('approve')} size="sm">
            Approve test correction
          </Button>
        </RemediationScope>
      ) : null}
      <details className="space-y-3 rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">Request report changes</summary>
        <label className="text-sm" htmlFor={`report-feedback-${item.report.reportRevisionId}`}>
          What should Appraise reconsider?
        </label>
        <Textarea
          id={`report-feedback-${item.report.reportRevisionId}`}
          onChange={event => setFeedback(event.target.value)}
          value={feedback}
        />
        <Button disabled={isPending || !feedback.trim()} onClick={() => submit('revision')} size="sm" variant="outline">
          Request changes
        </Button>
      </details>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}

function ReportRevision({ item, active, journeyId, stage, stateHash, projectId }: ReportRevisionProps) {
  const canReview = active && stage === 'REPORT_REVIEW' && !item.review
  return (
    <article className="space-y-5 rounded-lg border p-4" data-testid={`triage-report-${item.report.reportRevisionId}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">Results report</h3>
          <details className="mt-1 text-muted-foreground">
            <summary className="cursor-pointer text-[11px]">Technical details</summary>
            <p className="mt-1 break-all font-mono text-[11px]">
              {item.report.reportRevisionId} · {item.contentHash}
            </p>
          </details>
        </div>
        <StatusBadge label={active ? 'Active revision' : 'Historical revision'} tone={active ? 'info' : 'neutral'} />
      </div>
      <p className="text-sm font-semibold" aria-label="Requirement outcomes">
        {item.report.coverage.filter(row => row.outcome === 'PASSED').length} passed ·{' '}
        {item.report.coverage.filter(row => row.outcome === 'FAILED').length} failed ·{' '}
        {item.report.coverage.filter(row => ['UNRESOLVED', 'NOT_EVALUATED'].includes(row.outcome)).length} unverified
      </p>
      <p className="text-sm">{item.report.summary}</p>
      {canReview ? <ReportReviewControls item={item} journeyId={journeyId} stateHash={stateHash} /> : null}
      {!canReview && item.report.remediation ? <RemediationScope remediation={item.report.remediation} /> : null}
      <FindingList report={item.report} projectId={projectId} />
      <details>
        <summary className="cursor-pointer text-sm">Coverage by requirement</summary>
        <CoverageList report={item.report} projectId={projectId} />
      </details>
      <section className="space-y-1 text-sm" aria-label="Residual risks and recommendations">
        {item.report.residualRisks.length > 0 && <h3 className="font-semibold">Residual risks</h3>}
        <ul className="list-disc pl-5 text-muted-foreground">
          {item.report.residualRisks.map(value => (
            <li key={value}>{value}</li>
          ))}
        </ul>
        {item.report.recommendations.length > 0 && <h3 className="pt-2 font-semibold">Recommendations</h3>}
        <ul className="list-disc pl-5 text-muted-foreground">
          {item.report.recommendations.map(value => (
            <li key={value}>{value}</li>
          ))}
        </ul>
      </section>
      {item.review ? (
        <p className="rounded-lg bg-muted p-3 text-sm">
          {item.review.kind}: {item.review.feedback}
          {item.review.successorCycleId ? ` Successor cycle: ${item.review.successorCycleId}.` : ''}
        </p>
      ) : null}
    </article>
  )
}

export function TriageReportPanel({
  projectId,
  journeyId,
  stage,
  stateHash,
  triage,
  retainedNotes,
  compact,
}: {
  compact?: boolean
  journeyId: string
  stage: string
  stateHash: string
  projectId?: string
  triage: Triage | null
  retainedNotes?: Pick<QualityJourneyTriageReport, 'summary' | 'findings' | 'recommendations'> | null
}) {
  if (!triage || (!triage.assignments.length && !triage.reports.length)) return null
  // Keep the original revision and content hash intact for review actions.
  const reports = triage.reports.map(item => {
    if (!item.gaps?.length) return item
    const coverage = item.report.coverage.map(row => {
      const gap = item.gaps?.find(g => g.requirementId === row.requirementId)
      return gap && row.outcome === 'PASSED'
        ? { ...row, outcome: 'NOT_EVALUATED' as const, rationale: gap.reason }
        : row
    })
    return {
      ...item,
      report: { ...item.report, coverage, summary: item.gaps.map(g => g.statement + ' ' + g.reason).join(' ') },
    }
  })
  const active = reports.find(item => item.report.reportRevisionId === triage.activeReportRevisionId)
  if (compact && !retainedNotes)
    return (
      <div className="space-y-3 [overflow-wrap:anywhere]">
        {active && stage === 'REPORT_REVIEW' && !active.review && (
          <ReportReviewControls item={active} journeyId={journeyId} stateHash={stateHash} />
        )}
        <details className="space-y-3 text-sm">
          <summary className="app-focus w-fit cursor-pointer rounded-sm">Analysis and supporting evidence</summary>
          {active && (
            <>
              <p>{active.report.summary}</p>
              <FindingList report={active.report} projectId={projectId} />
              <CoverageList report={active.report} projectId={projectId} />
              {active.report.recommendations.length > 0 && !active.report.residualRisks.length && (
                <ul className="list-disc space-y-1 pl-4">
                  {active.report.recommendations.map(note => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
              {active.review && <p>{active.review.feedback}</p>}
              <p className="text-xs text-muted-foreground">
                Report {active.report.reportRevisionId} · {active.contentHash}
              </p>
            </>
          )}
          <AssignmentEvidence assignments={triage.assignments} />
        </details>
      </div>
    )
  return (
    <Card aria-label="Triage report history">
      <CardHeader>
        <CardTitle>Results</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6 [overflow-wrap:anywhere]">
        {retainedNotes ? (
          <section className="space-y-3 text-sm" aria-label="Assistant’s evidence notes">
            <h3 className="font-semibold">Assistant’s evidence notes</h3>
            <p className="text-muted-foreground">
              Appraise saved these notes with the attempt. Report review is unavailable.
            </p>
            <p>{retainedNotes.summary}</p>
            <details className="space-y-3">
              <summary className="cursor-pointer font-medium">Findings and suggested next steps</summary>
              <FindingList report={retainedNotes} projectId={projectId} />
              <ul className="list-disc space-y-1 pl-5">
                {retainedNotes.recommendations.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            </details>
          </section>
        ) : null}
        {reports
          .filter(item => item.report.reportRevisionId === triage.activeReportRevisionId)
          .map(item => (
            <ReportRevision
              projectId={projectId}
              active={item.report.reportRevisionId === triage.activeReportRevisionId}
              item={item}
              journeyId={journeyId}
              key={item.id}
              stage={stage}
              stateHash={stateHash}
            />
          ))}
        <AssignmentEvidence assignments={triage.assignments} />
      </CardContent>
    </Card>
  )
}
