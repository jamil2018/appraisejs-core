import { TemplateProvenance } from '@/components/quality-journey/template-provenance'
import { entityQuery } from '@/lib/entity-search'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { requireActiveProject } from '@/lib/active-project'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { requireExecutionModule, requireModuleRun } from '@/services/module/module-execution-scope'
import { authoringReturnTo } from '@/lib/authoring-location'
import { NativeSourcePanel } from './native-source-panel'
import { RetainedNativeSourcePanel } from './retained-native-source-panel'
import { HistoricalRerunControl } from './historical-rerun-control'
import Link from 'next/link'
import {
  historicalRunChoices,
  readHistoricalRerun,
  readJourneyAwaitingRetry,
} from '@/services/test-run/historical-rerun-service'
import { getTestRunByIdAction } from '@/actions/test-run/test-run-actions'
import { FirstTestNextSteps } from '@/components/first-test/first-test-next-steps'
import { TestRunDetails } from '@/components/test-run/test-run-details'
import { TestRunHeader } from '@/components/test-run/test-run-header'
import { TestRunLiveProvider } from '@/components/test-run/test-run-live-provider'
import { isTraceViewerRunning } from '@/services/test-run/test-run-service'
import { getTestRunDetailsData, getTraceViewerEligibleTestCases } from '@/components/test-run/test-run-details-helpers'
import { TestRunLogPanel } from '@/components/test-run/test-run-log-panel'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { journeyArtifactView } from '@/lib/quality-journey/artifact-viewer'
import { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Test Run Details',
  description: 'View test run execution details and live logs',
}

interface TestRunDetailPageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{
    project?: string
    view?: string
    back?: string
    module?: string
    filter?: string
    q?: string
    scenario?: string
    cursor?: string
    firstTest?: string
  }>
}

export default async function TestRunDetailPage({ params, searchParams }: TestRunDetailPageProps) {
  const { id } = await params
  const { scenario, project, view, back: returnTo, module: moduleId, filter, q, cursor, firstTest } = await searchParams
  const activeProject = await requireActiveProject(project)
  const selectedModule = await requireExecutionModule(activeProject.id, moduleId)
  if (selectedModule) await requireModuleRun(activeProject.id, selectedModule.id, id)
  const response = await getTestRunByIdAction(id, activeProject.id)

  const testRun = getTestRunDetailsData(response.data)
  if (response.error || !testRun) {
    return (
      <AuthoringLoadError
        subject="Test run"
        title={response.status === 404 ? 'Test Run Not Found' : 'Couldn’t load test run'}
        listHref={moduleExecutionHref('/test-runs', activeProject.id, selectedModule?.id, {
          filter,
          q: entityQuery(q),
          cursor,
        })}
        listLabel={selectedModule ? 'Back to module runs' : 'Back to project runs'}
        message={response.error ?? 'The saved test run could not be read.'}
      />
    )
  }

  const authoringBack = view === journeyArtifactView ? undefined : authoringReturnTo(returnTo, testRun.targetProjectId)
  const back = selectedModule
    ? moduleExecutionHref('/test-runs', testRun.targetProjectId, selectedModule.id, {
        filter,
        q: entityQuery(q),
        cursor,
      })
    : (authoringBack ??
      (view === journeyArtifactView
        ? undefined
        : moduleExecutionHref('/test-runs', testRun.targetProjectId, undefined, { filter, q: entityQuery(q), cursor })))
  const completedJourneyRun = testRun.intent === 'QUALITY_JOURNEY' && testRun.status === 'COMPLETED'
  const scope = { testRunId: testRun.id, targetProjectId: testRun.targetProjectId }
  const grouped = completedJourneyRun && testRun.id.startsWith('qjgtr_')
  const choices = grouped ? await historicalRunChoices(scope) : []
  const selected = choices.find(item => item.scenarioRevisionId === scenario)
  const rerun =
    completedJourneyRun && (!grouped || selected)
      ? await readHistoricalRerun({ ...scope, ...(selected && { scenarioRevisionId: selected.scenarioRevisionId }) })
      : null
  const waitingJourneyId =
    testRun.intent === 'QUALITY_JOURNEY' && testRun.status === 'QUEUED' ? await readJourneyAwaitingRetry(scope) : null
  return (
    <TestRunLiveProvider key={testRun.id} initialTestRun={testRun}>
      <TestRunHeader
        context={selectedModule?.name ?? activeProject.displayName}
        back={
          back
            ? {
                href: back,
                label: selectedModule
                  ? 'Back to module runs'
                  : authoringBack
                    ? 'Back to Authoring'
                    : 'Back to project runs',
              }
            : undefined
        }
        initialTestRun={testRun}
        artifactView={view === journeyArtifactView}
        moduleId={selectedModule?.id}
        filter={filter}
      />

      <div className="flex min-w-0 flex-col gap-4">
        {firstTest === '1' && <FirstTestNextSteps initialTestRun={testRun} />}
        {typeof response.data === 'object' &&
          response.data !== null &&
          'reportVerificationNote' in response.data &&
          typeof response.data.reportVerificationNote === 'string' && (
            <p className="text-sm text-muted-foreground">{response.data.reportVerificationNote}</p>
          )}
        {waitingJourneyId && (
          <p role="status" className="text-sm">
            This rerun is waiting for you.{' '}
            <Link
              className="app-focus underline underline-offset-4"
              href={workspaceRecordHref(testRun.targetProjectId, {
                kind: 'QUALITY_JOURNEY',
                id: waitingJourneyId,
                title: 'Journey',
              })}
            >
              Open its Journey
            </Link>{' '}
            and choose “Allow discovery and run retry”.
          </p>
        )}
        <TemplateProvenance projectId={testRun.targetProjectId} testRunId={testRun.id} />
        <TestRunDetails
          key={testRun.runId}
          testRun={testRun}
          initialRunningTraceViewers={getTraceViewerEligibleTestCases(testRun.testCases)
            .map(item => item.id)
            .filter(isTraceViewerRunning)}
        />
        {choices.length > 0 && (
          <nav className="space-y-2 text-sm" aria-label="Scenario reruns">
            <h3 className="font-medium">Select a scenario to review a rerun</h3>
            <ul className="space-y-1">
              {choices.map(row => {
                const item = testRun.testCases.find(t => t.testCaseId === row.testCaseId)
                if (!item) return null
                const query = new URLSearchParams({
                  project: testRun.targetProjectId,
                  scenario: row.scenarioRevisionId,
                })
                if (view === journeyArtifactView) query.set('view', view)
                if (selectedModule) query.set('module', selectedModule.id)
                if (authoringBack) query.set('back', authoringBack)
                return (
                  <li key={row.scenarioRevisionId}>
                    <Link
                      href={'/test-runs/' + encodeURIComponent(testRun.id) + '?' + query}
                      scroll={false}
                      prefetch={false}
                      aria-current={row === selected ? 'page' : undefined}
                      className="underline underline-offset-4 aria-[current=page]:font-semibold"
                    >
                      {item.recordedTitle ?? item.testCase.title}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </nav>
        )}
        {completedJourneyRun && !rerun && (!choices.length || selected) && (
          <p className="text-sm text-muted-foreground">A verified rerun scope is unavailable for this saved run.</p>
        )}
        {rerun && (
          <HistoricalRerunControl
            key={testRun.id + (selected?.scenarioRevisionId ?? '')}
            artifactView={view === journeyArtifactView}
            review={rerun}
            testRunId={testRun.id}
            projectId={testRun.targetProjectId}
          />
        )}
        {testRun.runSummary?.nativeSource ? (
          <RetainedNativeSourcePanel runId={testRun.runId} testRunId={testRun.id} projectId={testRun.targetProjectId} />
        ) : (
          testRun.intent === 'QUALITY_JOURNEY' && (
            <NativeSourcePanel runId={testRun.runId} testRunId={testRun.id} projectId={testRun.targetProjectId} />
          )
        )}

        <TestRunLogPanel runId={testRun.runId} projectId={testRun.targetProjectId} status={testRun.status} />
      </div>
    </TestRunLiveProvider>
  )
}
