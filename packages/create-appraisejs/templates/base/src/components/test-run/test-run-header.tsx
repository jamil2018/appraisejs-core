'use client'

import { FailureSummary } from '@/components/test-run/failure-summary'
import { runnerFailure } from '@/lib/test-failure/sort-failure'
import { DiscussRecordLink } from '@/components/navigation/discuss-record-link'

import { EntityHeader } from '@/components/data-state/entity-screen'
import { ViewReportButton } from '@/components/test-run/view-report-button'
import { EvidenceWarning, TestRunResultBadge, TestRunStatusBadge } from '@/components/test-run/test-run-report-badges'
import { Button } from '@/components/ui/button'
import { journeyRecordBriefHref } from '@/lib/quality-journey/record-context'
import { TestRunResult, TestRunTestCaseResult } from '@prisma/client'
import Link from 'next/link'
import { getEvidenceHealthMeta, isTerminalTestRunStatus, type TestRunDetailsData } from './test-run-details-helpers'
import { useLiveTestRun } from './test-run-live-provider'

type TestRunHeaderProps = {
  initialTestRun: TestRunDetailsData
  artifactView?: boolean
  context?: string
  back?: { href: string; label: string }
  moduleId?: string
  filter?: string
}

function attemptDescription(summary: NonNullable<TestRunDetailsData['runSummary']>) {
  const { attempt, ownershipUnconfirmed, neverStarted } = summary
  if (!attempt) return 'No recorded attempt'
  const state = attempt.state.toLowerCase()
  if (ownershipUnconfirmed) return `${attempt.id} · last recorded as ${state}`
  if (neverStarted && attempt.state === 'FAILED') return `${attempt.id} · preflight blocked`
  return `${attempt.id} · ${state}`
}

function runnerStopped({ evidenceHealth, runSummary }: TestRunHeaderProps['initialTestRun']) {
  return evidenceHealth === 'infrastructure_failure' && !runSummary?.ownershipUnconfirmed
}

export function TestRunHeader({
  initialTestRun,
  artifactView = false,
  moduleId,
  filter,
  context,
  back,
}: TestRunHeaderProps) {
  const testRun = useLiveTestRun(initialTestRun)
  const failedCases = testRun.testCases.filter(testCase => testCase.result === TestRunTestCaseResult.FAILED)
  const passedCount = testRun.testCases.filter(testCase => testCase.result === TestRunTestCaseResult.PASSED).length
  const untestedCount = testRun.testCases.filter(testCase => testCase.result === TestRunTestCaseResult.UNTESTED).length
  const summary = testRun.runSummary
  const outcomeTitle = summary?.ownershipUnconfirmed
    ? 'Termination unverified'
    : summary?.neverStarted
      ? 'Checks didn’t run'
      : {
          [TestRunResult.PASSED]: 'Run passed',
          [TestRunResult.FAILED]: 'Run failed',
          [TestRunResult.BLOCKED]: 'Run blocked pending human verification',
          [TestRunResult.CANCELLED]: 'Run cancelled',
          [TestRunResult.PENDING]: 'Run result pending',
        }[testRun.result]
  const untestedLabel =
    isTerminalTestRunStatus(testRun.status) || summary?.ownershipUnconfirmed ? 'without a recorded result' : 'pending'

  return (
    <div className="mb-4 flex min-w-0 flex-col gap-3">
      <EntityHeader title="Test Run Details" context={context} description={testRun.name} back={back}>
        {!artifactView && (
          <>
            <DiscussRecordLink projectId={testRun.targetProjectId} reference={{ kind: 'test-run', id: testRun.id }} />
            <Button
              nativeButton={false}
              variant="secondary"
              size="sm"
              render={
                <Link href={journeyRecordBriefHref(testRun.targetProjectId, { kind: 'test-run', id: testRun.id })} />
              }
            >
              Use in a Journey
            </Button>
          </>
        )}
        <ViewReportButton
          testRunStatus={testRun.status}
          reports={testRun.reports}
          reportUnavailable={
            testRun.evidenceHealth === 'invalid_missing_report' ||
            testRun.evidenceHealth === 'infrastructure_failure' ||
            summary?.neverStarted
          }
          artifactView={artifactView}
          moduleId={moduleId}
          filter={filter}
        />
      </EntityHeader>
      <section aria-labelledby="test-run-outcome-heading" className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          {summary?.ownershipUnconfirmed ? (
            <span className="text-sm font-medium text-warning">Needs attention</span>
          ) : summary?.neverStarted ? (
            <TestRunStatusBadge status={testRun.status} neverStarted />
          ) : (
            <TestRunResultBadge result={testRun.result} />
          )}
          <h2 id="test-run-outcome-heading" className="text-lg font-semibold">
            {outcomeTitle}
          </h2>
          <EvidenceWarning
            health={testRun.evidenceHealth}
            status={testRun.status}
            neverStarted={summary?.neverStarted}
          />
        </div>
        {summary?.ownershipUnconfirmed && (
          <p role="status" className="mt-1 text-sm text-warning">
            Appraise cannot confirm whether the original run is still active.
          </p>
        )}
        <p className="mt-1 text-sm text-muted-foreground">
          {passedCount} passed · {failedCases.length} failed · {untestedCount} {untestedLabel}
        </p>
        {runnerStopped(testRun) && <FailureSummary failure={runnerFailure} />}
        {summary && (
          <dl className="mt-3 grid min-w-0 gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Target</dt>
              <dd className="break-words">{summary.target}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Execution attempt</dt>
              <dd className="[overflow-wrap:anywhere]">{attemptDescription(summary)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Evidence</dt>
              <dd>{getEvidenceHealthMeta(testRun.evidenceHealth, testRun.status, summary.neverStarted).label}</dd>
            </div>
          </dl>
        )}
        {failedCases.length > 0 ? (
          <div className="mt-3 border-t border-border pt-3">
            <h3 className="text-sm font-semibold">Failed checks</h3>
            <ul className="mt-2 flex flex-wrap gap-2">
              {failedCases.map(testCase => (
                <li
                  key={testCase.id}
                  className="rounded-lg border border-danger-border bg-danger-surface/50 px-3 py-2 text-sm"
                >
                  {testCase.recordedTitle ?? testCase.testCase.title}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  )
}
