import { TemplateProvenance } from '@/components/quality-journey/template-provenance'
import { entityQuery } from '@/lib/entity-search'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { requireActiveProject } from '@/lib/active-project'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { requireExecutionModule, requireModuleRun } from '@/services/module/module-execution-scope'
import { authoringReturnTo } from '@/lib/authoring-location'
import { NativeSourcePanel } from './native-source-panel'
import { HistoricalRerunControl } from './historical-rerun-control'
import { readHistoricalRerun } from '@/services/test-run/historical-rerun-service'
import { getTestRunByIdAction } from '@/actions/test-run/test-run-actions'
import { TestRunDetails } from '@/components/test-run/test-run-details'
import { TestRunHeader } from '@/components/test-run/test-run-header'
import { getTestRunDetailsData } from '@/components/test-run/test-run-details-helpers'
import { TestRunLogPanel } from '@/components/test-run/test-run-log-panel'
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
    cursor?: string
  }>
}

export default async function TestRunDetailPage({ params, searchParams }: TestRunDetailPageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const { project, view, back: returnTo, module: moduleId, filter, q, cursor } = query
  const activeProject = await requireActiveProject(project)
  const [selectedModule, response] = await Promise.all([
    requireExecutionModule(activeProject.id, moduleId),
    getTestRunByIdAction(id, activeProject.id),
  ])
  if (selectedModule) await requireModuleRun(activeProject.id, selectedModule.id, id)

  const testRun = getTestRunDetailsData(response.data)
  if (response.error || !testRun) {
    return (
      <AuthoringLoadError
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
  const rerun = completedJourneyRun
    ? await readHistoricalRerun({ testRunId: testRun.id, targetProjectId: testRun.targetProjectId })
    : null
  return (
    <>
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
        {typeof response.data === 'object' &&
          response.data !== null &&
          'reportVerificationNote' in response.data &&
          typeof response.data.reportVerificationNote === 'string' && (
            <p className="text-sm text-muted-foreground">{response.data.reportVerificationNote}</p>
          )}
        <TemplateProvenance projectId={testRun.targetProjectId} testRunId={testRun.id} />
        <TestRunDetails testRun={testRun} />
        {completedJourneyRun && !rerun && (
          <p className="text-sm text-muted-foreground">A verified rerun scope is unavailable for this saved run.</p>
        )}
        {rerun && (
          <HistoricalRerunControl
            key={testRun.id}
            artifactView={view === journeyArtifactView}
            review={rerun}
            testRunId={testRun.id}
            projectId={testRun.targetProjectId}
          />
        )}
        {testRun.intent === 'QUALITY_JOURNEY' && (
          <NativeSourcePanel runId={testRun.runId} testRunId={testRun.id} projectId={testRun.targetProjectId} />
        )}

        <TestRunLogPanel runId={testRun.runId} projectId={testRun.targetProjectId} status={testRun.status} />
      </div>
    </>
  )
}
