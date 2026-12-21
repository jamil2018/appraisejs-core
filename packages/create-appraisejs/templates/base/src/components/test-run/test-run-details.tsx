'use client'

import { TestRunStatus, TestRunTestCaseResult } from '@prisma/client'
import { Info, LoaderCircle, Tag as TagIcon, Tags, TestTubeDiagonal, TestTubes, Timer, Trash } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { cn, formatDateTime } from '@/lib/utils'
import { TraceViewerIdleLabel, TraceViewerOpeningLabel, TraceViewerRunningLabel } from './trace-viewer-button-label'

import {
  isTerminalTestRunStatus,
  getDurationSeconds,
  getEvidenceHealthMeta,
  getTestCaseResultMeta,
  getTestCaseStatusMeta,
  getTestRunResultText,
  getTestRunStatusMeta,
  type TestRunDetailsData,
} from './test-run-details-helpers'
import { useTestRunDetails } from './use-test-run-details'
import { testRunResultPresentation } from './test-run-report-badges'
import { RunCockpit } from './run-cockpit'

type TestRunDetailsProps = {
  testRun: TestRunDetailsData
}

export function TestRunDetails({ testRun: initialTestRun }: TestRunDetailsProps) {
  const { testRun, loadingTraceViewer, runningTraceViewers, isCancelling, handleViewTrace, handleCancelRun } =
    useTestRunDetails({ initialTestRun })

  const ownershipUnconfirmed = testRun.runSummary?.ownershipUnconfirmed
  const statusMeta = getTestRunStatusMeta(testRun.status, testRun.result)
  const evidenceHealthMeta = getEvidenceHealthMeta(
    testRun.evidenceHealth,
    testRun.status,
    testRun.runSummary?.neverStarted,
  )
  const durationSeconds = getDurationSeconds(testRun.startedAt, testRun.completedAt)
  const StatusIcon = statusMeta.icon
  const EvidenceIcon = evidenceHealthMeta.icon

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <RunCockpit
        runId={testRun.runId}
        projectId={testRun.targetProjectId}
        logsHref="#test-run-logs"
        ownershipUnconfirmed={ownershipUnconfirmed}
        actions={
          testRun.status === TestRunStatus.RUNNING ? (
            <Button onClick={handleCancelRun} disabled={isCancelling} variant="destructive" size="sm">
              {isCancelling ? (
                <>
                  <LoaderCircle className="size-4 motion-safe:animate-spin" />
                  Cancelling…
                </>
              ) : (
                <>
                  <Trash className="size-4" />
                  Cancel Run
                </>
              )}
            </Button>
          ) : null
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="p-4">
            <CardTitle className="flex items-center">
              <Info className="mr-2 size-6 shrink-0" />
              <h3 className="text-lg font-semibold">Test Run Information</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 p-4 pt-0">
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Status</span>
              <Badge variant="outline" className={cn(statusMeta.badgeClassName, 'max-w-full justify-self-end py-1')}>
                <span className="mr-1">
                  {!ownershipUnconfirmed && (
                    <StatusIcon
                      className={cn(
                        'size-4',
                        !ownershipUnconfirmed && testRun.status === TestRunStatus.RUNNING && 'animate-spin',
                      )}
                    />
                  )}
                </span>
                <span>{ownershipUnconfirmed ? 'Needs attention' : statusMeta.label}</span>
              </Badge>
            </div>
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Result</span>
              <StatusBadge
                {...testRunResultPresentation[testRun.result]}
                label={ownershipUnconfirmed ? 'Termination unverified' : getTestRunResultText(testRun.result)}
                className="justify-self-end"
              />
            </div>
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Evidence</span>
              <Badge
                variant="outline"
                className={cn(evidenceHealthMeta.badgeClassName, 'max-w-full justify-self-end py-1')}
              >
                <EvidenceIcon className="mr-1 size-4" />
                <span>{evidenceHealthMeta.label}</span>
              </Badge>
            </div>
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Run ID</span>
              <span className="min-w-0 break-all text-right font-mono text-sm">{testRun.runId}</span>
            </div>
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Environment record</span>
              <span className="min-w-0 break-words text-right text-sm">{testRun.environment.name}</span>
            </div>
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Browser</span>
              <span className="min-w-0 break-words text-right text-sm">{testRun.browserEngine}</span>
            </div>
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Workers</span>
              <span className="min-w-0 break-words text-right text-sm">{testRun.testWorkersCount || 1}</span>
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="p-4">
            <CardTitle className="flex items-center">
              <Timer className="mr-2 size-6 shrink-0" />
              <h3 className="text-lg font-semibold">Timing</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 p-4 pt-0">
            <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
              <span className="text-sm font-medium">Started At</span>
              <span className="min-w-0 break-words text-right text-sm">{formatDateTime(testRun.startedAt)}</span>
            </div>
            {testRun.completedAt ? (
              <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
                <span className="text-sm font-medium">Completed At</span>
                <span className="min-w-0 break-words text-right text-sm">{formatDateTime(testRun.completedAt)}</span>
              </div>
            ) : null}
            {durationSeconds !== null ? (
              <div className="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-3">
                <span className="text-sm font-medium">Duration</span>
                <span className="min-w-0 break-words text-right text-sm">{durationSeconds}s</span>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card className="min-w-0 md:col-span-2">
          <CardHeader className="p-4">
            <CardTitle className="flex items-center">
              <Tags className="mr-2 size-6 shrink-0" />
              <h3 className="text-lg font-semibold">Tags</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            {testRun.tags.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {testRun.tags.map(tag => (
                  <Badge key={tag.id} variant="outline" className="max-w-full bg-secondary text-foreground">
                    <TagIcon className="mr-2 size-4 shrink-0 text-foreground" />
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{tag.name}</span>
                  </Badge>
                ))}
              </div>
            ) : (
              <span className="text-sm text-muted-foreground">No tags</span>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 md:col-span-2">
          <CardHeader className="p-4">
            <CardTitle className="flex items-center">
              <TestTubes className="mr-2 size-6 shrink-0" />
              <h3 className="text-lg font-semibold">Test Cases ({testRun.testCases.length})</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            {testRun.testCases.length > 0 ? (
              <div className="flex flex-col gap-2">
                {testRun.testCases.map(testCase => {
                  const testCaseStatusMeta = getTestCaseStatusMeta(testCase.status)
                  const testCaseResultMeta = getTestCaseResultMeta(testCase.result)
                  const incomplete = testCase.status === 'PENDING' || testCase.status === 'RUNNING'
                  const lastRecorded = incomplete && isTerminalTestRunStatus(testRun.status)
                  const TestCaseStatusIcon = testCaseStatusMeta.icon
                  const TestCaseResultIcon = testCaseResultMeta.icon

                  return (
                    <div
                      key={testCase.id}
                      className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-secondary p-3 lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="flex min-w-0 items-start gap-2">
                        <TestTubeDiagonal
                          className={cn(
                            'size-6 shrink-0 text-foreground',
                            testCase.result === TestRunTestCaseResult.PASSED
                              ? 'text-success'
                              : testCase.result === TestRunTestCaseResult.FAILED
                                ? 'text-danger'
                                : testCase.result === TestRunTestCaseResult.UNTESTED
                                  ? 'text-muted-foreground'
                                  : 'text-muted-foreground',
                          )}
                        />
                        <div className="flex min-w-0 flex-col gap-1 break-words">
                          <span className="text-sm font-semibold">
                            {testCase.recordedTitle ?? testCase.testCase.title}
                          </span>
                          {!testCase.recordedTitle && (
                            <span className="text-xs text-muted-foreground">{testCase.testCase.description}</span>
                          )}
                          {testCase.testSuite ? (
                            <div className="pt-1">
                              <Badge variant="outline" className="max-w-full text-wrap text-[11px]">
                                Suite: {testCase.testSuite.name}
                              </Badge>
                            </div>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                        <Badge variant="outline" className="bg-secondary text-xs text-foreground">
                          <div className="flex items-center gap-1.5 py-1">
                            <TestCaseStatusIcon
                              className={cn(
                                'size-4',
                                testCaseStatusMeta.iconClassName,
                                incomplete && !lastRecorded ? 'motion-safe:animate-spin' : undefined,
                              )}
                            />
                            <span>
                              {lastRecorded
                                ? `Last recorded as ${testCaseStatusMeta.label.toLowerCase()}`
                                : testCaseStatusMeta.label}
                            </span>
                          </div>
                        </Badge>
                        <Badge variant="outline" className="bg-secondary text-xs text-foreground">
                          <div className="flex items-center gap-1.5 py-1">
                            <TestCaseResultIcon className={cn('size-4', testCaseResultMeta.iconClassName)} />
                            <span>{testCaseResultMeta.label}</span>
                          </div>
                        </Badge>
                        {testCase.result === TestRunTestCaseResult.FAILED && testCase.tracePath ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleViewTrace(testCase.id)}
                            disabled={loadingTraceViewer === testCase.id || runningTraceViewers.has(testCase.id)}
                            className="w-28 bg-transparent text-xs"
                          >
                            {loadingTraceViewer === testCase.id ? (
                              <TraceViewerOpeningLabel />
                            ) : runningTraceViewers.has(testCase.id) ? (
                              <TraceViewerRunningLabel />
                            ) : (
                              <TraceViewerIdleLabel />
                            )}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <span className="text-sm text-muted-foreground">No test cases</span>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
