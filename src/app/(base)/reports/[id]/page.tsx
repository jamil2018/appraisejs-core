import { readNativeAdvancedMetric } from '@/lib/engine-native/advanced-artifact-bundle'
import { readNativeVariableDiagnostic } from '@/lib/engine-native/native-variable-diagnostic'
import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { BackLink } from '@/components/navigation/back-link'
import { TemplateProvenance } from '@/components/quality-journey/template-provenance'
import { entityQuery } from '@/lib/entity-search'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import { reportByteVerificationMessage } from '@/services/test-run/journey-report-seal'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import { ReportTraceNotice } from './report-trace-notice'
import { DiscussRecordLink } from '@/components/navigation/discuss-record-link'
import { EntityHeader } from '@/components/data-state/entity-screen'
import { BrowserEngine } from '@prisma/client'
import { ChartLine } from 'lucide-react'
import { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { authoringReturnTo, withAuthoringReturn } from '@/lib/authoring-location'
import ReportMetricCard from '../report-metric-card'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/ui/status-badge'
import { EvidenceWarning, TestRunResultBadge, TestRunStatusBadge } from '@/components/test-run/test-run-report-badges'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DurationChart, FeatureChart, OverviewChart } from '../report-charts'
import ReportViewTable from '../report-view-table'
import { getReportByIdAction } from '@/actions/reports/report-actions'
import { notFound } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { journeyRecordBriefHref } from '@/lib/quality-journey/record-context'
import { journeyArtifactView, journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import { reportStepEvidenceHref, reportStepScreenshotHref } from '@/lib/report-step-evidence'
import { cn } from '@/lib/utils'
import { requireActiveProject } from '@/lib/active-project'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { requireExecutionModule, requireModuleReport } from '@/services/module/module-execution-scope'
import { readSortedFailures } from '@/services/report/sorted-failures'
import { FailureSummary } from '@/components/test-run/failure-summary'
import { FailureExplanation } from './failure-explanation'
import { ApprovedAssertion } from './approved-assertion'
import { ReportEvidenceFocus } from './report-evidence-focus'
import {
  browserIcons,
  durationByFeatureBarChartConfig,
  formatDateTime,
  formatDuration,
  getDurationData,
  getFeatureData,
  getOverviewData,
  getReportMetrics,
  getReportOutcome,
  isValidReportDetail,
  overViewPieChartConfig,
  resultByFeatureBarChartConfig,
  type ReportDetailWithRelations,
} from '../report-detail-helpers'

export const metadata: Metadata = {
  title: 'View Report',
  description: 'View report details and live logs',
}

const browserEngineToBadge = (browserEngine: BrowserEngine) => {
  switch (browserEngine) {
    case BrowserEngine.CHROMIUM:
      return <StatusBadge label="Chromium" tone="neutral" icon={browserIcons[BrowserEngine.CHROMIUM]} />
    case BrowserEngine.FIREFOX:
      return <StatusBadge label="Firefox" tone="neutral" icon={browserIcons[BrowserEngine.FIREFOX]} />
    case BrowserEngine.WEBKIT:
      return <StatusBadge label="WebKit" tone="neutral" icon={browserIcons[BrowserEngine.WEBKIT]} />
    default:
      return <StatusBadge label="Unknown browser" tone="neutral" />
  }
}

const ViewReport = async ({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{
    step?: string | string[]
    view?: string
    opening?: string
    back?: string
    project?: string
    module?: string
    filter?: string
    q?: string
  }>
}) => {
  const [{ id }, { step: selectedStepId, view, opening, back: returnTo, project, module: moduleId, filter, q }] =
    await Promise.all([params, searchParams])
  const artifactView = view === journeyArtifactView
  const activeProject = await requireActiveProject(project)
  const { reportView } = await readPersonalDefaults()
  const detailed = (opening === 'overview' || opening === 'detail' ? opening : reportView) === 'detail'
  const selectedModule = await requireExecutionModule(activeProject.id, moduleId)
  if (selectedModule) await requireModuleReport(activeProject.id, selectedModule.id, id)

  // Fetch report data
  const reportResponse = await getReportByIdAction(id, activeProject.id)
  if (reportResponse.status === 404) notFound()
  if (reportResponse.status !== 200 || !reportResponse.data) {
    return (
      <AuthoringLoadError
        subject="Report"
        title="Couldn’t load report"
        listHref={moduleExecutionHref('/reports', activeProject.id, selectedModule?.id)}
        listLabel={selectedModule ? 'Back to module reports' : 'Back to project reports'}
        message={reportResponse.error ?? 'The saved report could not be read.'}
      />
    )
  }

  if (!isValidReportDetail(reportResponse.data)) {
    notFound()
  }

  const report: ReportDetailWithRelations = reportResponse.data
  const testRun = report.testRun
  const nativeReport =
    !!testRun.engineNativeQualification || report.features.some(feature => feature.uri?.startsWith('native:'))
  const currentEvidence =
    nativeReport ||
    (testRun.runtimeCapsule &&
      testRun.evidenceHealth === 'valid' &&
      (testRun.status === 'COMPLETED' || testRun.status === 'CANCELLED'))
      ? await summarizeRunEvidence(testRun.runId, undefined, undefined, {
          id: testRun.id,
          targetProjectId: testRun.targetProjectId,
        })
      : null
  if (
    nativeReport &&
    (testRun.engineNativeQualification?.status !== 'COMPLETED' ||
      !currentEvidence ||
      currentEvidence.evidenceHealth.startsWith('invalid_'))
  ) {
    return (
      <AuthoringLoadError
        subject="Report"
        title="Couldn’t verify native report"
        listHref={moduleExecutionHref('/reports', activeProject.id, selectedModule?.id)}
        listLabel={selectedModule ? 'Back to module reports' : 'Back to project reports'}
        message="The run receipt, source or report no longer matches its recorded evidence."
      />
    )
  }
  const selectedCase =
    typeof selectedStepId === 'string'
      ? report.testCases.find(testCase => testCase.reportScenario?.steps.some(step => step.id === selectedStepId))
      : undefined
  const selectedStep = selectedCase?.reportScenario?.steps.find(step => step.id === selectedStepId)
  if (selectedStepId !== undefined && !selectedStep) notFound()
  const advancedMetric = readNativeAdvancedMetric(selectedStep?.nativeAdvancedMetricJson)
  const diagnostic = readNativeVariableDiagnostic(selectedStep?.nativeDiagnosticJson)
  const authoringBack = artifactView ? undefined : authoringReturnTo(returnTo, testRun.targetProjectId)
  const back = selectedModule
    ? moduleExecutionHref('/reports', testRun.targetProjectId, selectedModule.id, { q: entityQuery(q) })
    : (authoringBack ??
      (artifactView
        ? undefined
        : moduleExecutionHref('/reports', testRun.targetProjectId, undefined, { q: entityQuery(q) })))
  const evidenceScope = { moduleId: selectedModule?.id, filter, back: authoringBack, q: entityQuery(q) }
  const reportPath = journeyArtifactViewerHref(
    moduleExecutionHref(`/reports/${encodeURIComponent(id)}`, testRun.targetProjectId, selectedModule?.id, {
      filter,
      q: entityQuery(q),
    }),
    artifactView,
  )
  const reportHref = authoringBack ? withAuthoringReturn(reportPath, authoringBack) : reportPath
  const linkedFailedStep = selectedCase?.reportScenario?.steps.find(step => step.status === 'FAILED')
  const returnAnchor = linkedFailedStep ? `failed-report-step-${linkedFailedStep.id}` : 'report-outcome'

  const { totalTests, passedTests, failedTests, untestedTests } = getReportMetrics(report)
  const outcome = getReportOutcome(report)
  const failedCases = report.testCases.filter(item => item.testRunTestCase.result === 'FAILED')
  const sortedFailures = failedCases.length
    ? await readSortedFailures({ reportId: report.id, targetProjectId: testRun.targetProjectId })
    : []
  const selectedFailure = sortedFailures.find(({ reportStepId }) => reportStepId === selectedStep?.id)
  const overviewData = getOverviewData(report)
  const featureData = getFeatureData(report)
  const durationData = getDurationData(report)

  const checks = (
    <section aria-labelledby="report-checks-heading" className="min-w-0">
      <h2 id="report-checks-heading" className="mb-2 text-base font-semibold">
        Check outcomes and evidence
      </h2>
      <ReportViewTable report={report} />
    </section>
  )
  const charts = (
    <div className="grid gap-4">
      <Card className="flex min-w-0 flex-col shadow-none">
        <CardHeader className="shrink-0 p-4">
          <div className="flex items-center gap-2">
            <ChartLine aria-hidden="true" className="size-4 text-muted-foreground" />
            <CardTitle className="text-base font-semibold">Visualizations</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="flex min-h-[20rem] flex-1 flex-col overflow-hidden p-4 pt-0">
          <Tabs defaultValue="overview" className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <TabsList className="grid w-full grid-cols-3 bg-secondary/60 p-1">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="feature">Feature</TabsTrigger>
              <TabsTrigger value="duration">Duration</TabsTrigger>
            </TabsList>
            <TabsContent value="overview" className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
              <OverviewChart config={overViewPieChartConfig} data={overviewData} />
            </TabsContent>
            <TabsContent value="feature" className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
              <FeatureChart config={resultByFeatureBarChartConfig} data={featureData} />
            </TabsContent>
            <TabsContent value="duration" className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
              <DurationChart config={durationByFeatureBarChartConfig} data={durationData} />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  )
  const configuration = (
    <EvidenceDisclosure title="Run configuration" key={String(detailed)} defaultOpen={detailed}>
      <dl className="flex flex-col gap-3 text-sm text-muted-foreground">
        {[
          ['Environment Name', testRun.environment.name],
          ['Environment Base URL', testRun.environment.baseUrl],
          ['Environment API Base URL', testRun.environment.apiBaseUrl || '-'],
          ['Requested test workers', testRun.testWorkersCount || 1],
        ].map(([label, value]) => (
          <div
            key={label}
            className="grid gap-1 border-b border-border pb-3 sm:grid-cols-[minmax(9rem,0.8fr)_minmax(0,1.2fr)] sm:gap-3"
          >
            <dt>{label}</dt>
            <dd className="min-w-0 break-words font-medium text-foreground">{value}</dd>
          </div>
        ))}
        <div className="grid gap-1 border-b border-border pb-3 sm:grid-cols-[minmax(9rem,0.8fr)_minmax(0,1.2fr)] sm:gap-3">
          <dt>Browser Engine</dt>
          <dd>{browserEngineToBadge(testRun.browserEngine)}</dd>
        </div>
        <div className="grid gap-1 sm:grid-cols-[minmax(9rem,0.8fr)_minmax(0,1.2fr)] sm:gap-3">
          <dt>Test Run Status</dt>
          <dd>
            <TestRunStatusBadge status={testRun.status} />
          </dd>
        </div>
      </dl>
    </EvidenceDisclosure>
  )
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <TemplateProvenance projectId={testRun.targetProjectId} testRunId={testRun.id} />
      <ReportEvidenceFocus stepId={selectedStep?.id} />
      <EntityHeader
        title={'Test Run Report: ' + report.testRun.name}
        context={selectedModule?.name ?? activeProject.displayName}
        description={
          testRun.completedAt
            ? [
                formatDateTime(testRun.completedAt),
                testRun.startedAt && formatDuration(testRun.startedAt, testRun.completedAt),
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        back={
          back
            ? {
                href: back,
                label: selectedModule
                  ? 'Back to module reports'
                  : authoringBack
                    ? 'Back to Authoring'
                    : 'Back to project reports',
              }
            : undefined
        }
      >
        {!artifactView && (
          <>
            <DiscussRecordLink projectId={testRun.targetProjectId} reference={{ kind: 'report', id: report.id }} />
            <Button
              nativeButton={false}
              variant="secondary"
              size="sm"
              render={
                <Link href={journeyRecordBriefHref(testRun.targetProjectId, { kind: 'report', id: report.id })} />
              }
            >
              Use in a Journey
            </Button>
          </>
        )}
      </EntityHeader>
      {selectedStep && selectedCase && (
        <section
          id="step-evidence"
          aria-labelledby="step-evidence-heading"
          className="app-focus scroll-mt-20 space-y-3 rounded-xl border border-border bg-card p-4"
          tabIndex={-1}
        >
          <BackLink href={`${reportHref}#${returnAnchor}`} prefetch={false}>
            Back to report
          </BackLink>
          <div className="space-y-1">
            <h2 id="step-evidence-heading" className="text-base font-semibold">
              Step evidence
            </h2>
            <p className="text-sm text-muted-foreground">{selectedCase.testRunTestCase.testCase.title}</p>
            <p className="break-words text-sm font-medium">
              {selectedStep.keyword.trim()} {selectedStep.name}
            </p>
            <StatusBadge
              label={
                selectedStep.status === 'FAILED'
                  ? 'Failed'
                  : selectedStep.status === 'PASSED'
                    ? 'Passed'
                    : selectedStep.status === 'SKIPPED'
                      ? 'Skipped'
                      : 'Unverified'
              }
              tone={
                selectedStep.status === 'FAILED' ? 'danger' : selectedStep.status === 'PASSED' ? 'success' : 'neutral'
              }
            />
          </div>
          {selectedStep.status === 'FAILED' && testRun.intent === 'QUALITY_JOURNEY' && (
            <ApprovedAssertion
              reportId={report.id}
              reportStepId={selectedStep.id}
              targetProjectId={testRun.targetProjectId}
            />
          )}
          {selectedStep.status === 'FAILED' && selectedFailure && <FailureSummary failure={selectedFailure.failure} />}
          {selectedStep.status === 'FAILED' && testRun.intent === 'QUALITY_JOURNEY' && (
            <FailureExplanation
              reportId={report.id}
              reportStepId={selectedStep.id}
              targetProjectId={testRun.targetProjectId}
              artifactView={artifactView}
              evidenceScope={evidenceScope}
            />
          )}
          {selectedStep.screenshotPath ? (
            <a
              href={reportStepScreenshotHref(testRun.targetProjectId, selectedStep.id)}
              className="app-focus block max-w-2xl rounded-lg"
            >
              <Image
                alt={`Screenshot for ${selectedStep.name}`}
                className="max-h-[60vh] w-full rounded-lg border border-border object-contain"
                src={reportStepScreenshotHref(testRun.targetProjectId, selectedStep.id)}
                width={1280}
                height={720}
                unoptimized
              />
            </a>
          ) : (
            <p className="text-sm text-muted-foreground">This step has no recorded screenshot.</p>
          )}
          {diagnostic && (
            <div className="rounded-lg border bg-muted/30 p-3 text-sm" aria-label="Native variable diagnostic">
              <p className="font-medium">Stored variable ({diagnostic.type})</p>
              <p className="break-all text-muted-foreground">{diagnostic.value}</p>
            </div>
          )}
          {selectedStep.nativeFlowSkipReason && (
            <p className="rounded-lg border bg-muted/30 p-3 text-sm" aria-label="Native flow skip reason">
              {selectedStep.nativeFlowSkipReason === 'branch'
                ? 'Not selected by the observed branch.'
                : selectedStep.nativeFlowSkipReason === 'blocked'
                  ? 'Blocked by a preceding native flow failure.'
                  : 'No completed Action evidence was returned.'}
            </p>
          )}
          {advancedMetric?.kind === 'visual' && (
            <div className="rounded-lg border bg-muted/30 p-3 text-sm" aria-label="Native visual comparison metric">
              <p className="font-medium">Reviewed PNG comparison</p>
              <p>
                {advancedMetric.metrics.width} × {advancedMetric.metrics.height} pixels
              </p>
              <p>
                {advancedMetric.metrics.changed} of {advancedMetric.metrics.pixels} pixels changed (
                {((100 * advancedMetric.metrics.changed) / advancedMetric.metrics.pixels).toFixed(2)}%)
              </p>
            </div>
          )}
          {advancedMetric?.kind === 'accessibility' && (
            <div className="rounded-lg border bg-muted/30 p-3 text-sm" aria-label="Native accessibility scan metric">
              <p className="font-medium">Automated accessibility rules (not a conformance verdict)</p>
              <p>
                {advancedMetric.metrics.violationCount} violating nodes, {advancedMetric.metrics.incompleteCount} needs
                review, {advancedMetric.metrics.passRules} passed rules
              </p>
              {[...advancedMetric.metrics.violations, ...advancedMetric.metrics.incomplete].map((rule, i) => (
                <p key={i}>
                  {rule.id}: {rule.count}
                </p>
              ))}
            </div>
          )}
          {selectedStep.errorMessage && (
            <pre
              className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-3 text-xs"
              aria-label="Observed step error"
            >
              {selectedStep.errorMessage.slice(0, 2_000)}
            </pre>
          )}
        </section>
      )}
      <section
        id="report-outcome"
        tabIndex={-1}
        aria-labelledby="report-outcome-heading"
        className={cn(
          'app-focus rounded-xl border border-border bg-card p-4',
          outcome.tone === 'danger' && 'border-danger-border',
          outcome.tone === 'warning' && 'border-warning-border',
          outcome.tone === 'success' && 'border-success-border',
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <TestRunResultBadge result={testRun.result} className="text-sm" />
          <h2 id="report-outcome-heading" className="text-lg font-semibold">
            {outcome.title}
          </h2>
          {currentEvidence?.reportByteVerification === 'mismatch' ? (
            <span className="text-sm font-medium text-warning">Report file does not match the recorded run</span>
          ) : (
            <EvidenceWarning
              health={currentEvidence?.evidenceHealth ?? testRun.evidenceHealth}
              status={testRun.status}
            />
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{outcome.description}</p>
        {failedCases.length > 0 ? (
          <div className="mt-3 border-t border-border pt-3">
            <h3 className="text-sm font-semibold">Failed checks</h3>
            <ul className="mt-2 space-y-2 text-sm">
              {failedCases.map(item => {
                const failedStep = item.reportScenario?.steps.find(step => step.status === 'FAILED')
                const sorted = sortedFailures.find(
                  ({ testRunTestCaseId }) => testRunTestCaseId === item.testRunTestCaseId,
                )
                const failedHook = item.reportScenario?.hooks.find(hook => hook.status === 'FAILED')
                return (
                  <li key={item.id} className="rounded-lg border border-danger-border bg-danger-surface/50 px-3 py-2">
                    <span className="font-medium">{item.testRunTestCase.testCase.title}</span>
                    {sorted && <FailureSummary failure={sorted.failure} />}
                    {failedStep ? (
                      <Link
                        id={`failed-report-step-${failedStep.id}`}
                        prefetch={false}
                        href={journeyArtifactViewerHref(
                          reportStepEvidenceHref(testRun.targetProjectId, report.id, failedStep.id, evidenceScope),
                          artifactView,
                        )}
                        className="app-focus block w-fit break-words rounded-sm text-info underline underline-offset-4"
                      >
                        Failed step: {failedStep.keyword} {failedStep.name}
                      </Link>
                    ) : failedHook ? (
                      <span className="block text-muted-foreground">Failed hook: {failedHook.keyword}</span>
                    ) : null}
                    {testRun.intent === 'QUALITY_JOURNEY' && failedStep && selectedStep?.id !== failedStep.id && (
                      <FailureExplanation
                        reportId={report.id}
                        reportStepId={failedStep.id}
                        targetProjectId={testRun.targetProjectId}
                        artifactView={artifactView}
                        evidenceScope={evidenceScope}
                      />
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}
      </section>
      <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
        <ReportMetricCard title="Total Tests" value={totalTests.toString()} />
        <ReportMetricCard title="Passed" value={passedTests.toString()} />
        <ReportMetricCard title="Failed" value={failedTests.toString()} />
        <ReportMetricCard title="Untested" value={untestedTests.toString()} />
      </div>
      {!artifactView && !selectedStep && (
        <nav aria-label="Report view" className="flex gap-1">
          {(['overview', 'detail'] as const).map(mode => {
            const current = (mode === 'detail') === detailed
            return (
              <Link
                key={mode}
                prefetch={false}
                scroll={false}
                href={reportHref + '&opening=' + mode}
                aria-current={current ? 'page' : undefined}
                className="app-focus rounded-md px-3 py-2 text-sm aria-[current=page]:bg-muted aria-[current=page]:font-semibold"
              >
                {mode === 'detail' ? 'Detailed evidence' : 'Report overview'}
              </Link>
            )
          })}
        </nav>
      )}
      <EvidenceDisclosure title="Run evidence and diagnostics" defaultOpen>
        <p className="mt-1 text-sm text-muted-foreground">
          Recorded evidence status: {testRun.evidenceHealth.replaceAll('_', ' ')}
        </p>
        {!nativeReport && currentEvidence && (
          <p className="text-sm text-muted-foreground">
            {currentEvidence.reportByteVerification &&
            (currentEvidence.reportByteVerification === 'mismatch' || currentEvidence.evidenceHealth === 'valid')
              ? reportByteVerificationMessage[currentEvidence.reportByteVerification]
              : 'The current report artifact could not be verified. The recorded run result is retained.'}
          </p>
        )}
        {testRun.runtimeCapsule && (
          <ReportTraceNotice
            runId={testRun.runId}
            expectedTestRunId={testRun.id}
            expectedTargetProjectId={testRun.targetProjectId}
          />
        )}
        <div className="mt-3 flex flex-wrap gap-3 text-sm">
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={
              <Link
                href={journeyArtifactViewerHref(
                  moduleExecutionHref(
                    `/test-runs/${encodeURIComponent(testRun.id)}`,
                    testRun.targetProjectId,
                    selectedModule?.id,
                    { filter },
                  ),
                  artifactView,
                )}
              />
            }
          >
            View run diagnostics
          </Button>
          {currentEvidence?.evidenceHealth === 'valid' ? (
            <a
              className="app-focus rounded-sm text-primary underline underline-offset-4"
              href={`/api/test-runs/${encodeURIComponent(testRun.runId)}/download?targetProjectId=${encodeURIComponent(testRun.targetProjectId)}`}
            >
              Download recorded run artifacts
            </a>
          ) : (
            <span className="text-muted-foreground">Recorded artifact download is unavailable for this run.</span>
          )}
        </div>
      </EvidenceDisclosure>
      {detailed ? (
        <>
          {configuration}
          {checks}
          {charts}
        </>
      ) : (
        <>
          {charts}
          {checks}
          {configuration}
        </>
      )}
    </div>
  )
}

export default ViewReport
