import { authoringReturnTo } from '@/lib/authoring-location'
import Link from 'next/link'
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
  title: 'Appraise | Test Run Details',
  description: 'View test run execution details and live logs',
}

interface TestRunDetailPageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{ project?: string; view?: string; back?: string }>
}

export default async function TestRunDetailPage({ params, searchParams }: TestRunDetailPageProps) {
  const { id } = await params
  const { project, view, back: returnTo } = await searchParams
  const response = await getTestRunByIdAction(id, project)

  if (response.error || !response.data) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="text-center">
          <h2 className="text-2xl font-bold">Test Run Not Found</h2>
          <p className="mt-2 text-muted-foreground">
            {response.error || 'The test run you are looking for does not exist.'}
          </p>
        </div>
      </div>
    )
  }

  const testRun = getTestRunDetailsData(response.data)
  if (!testRun) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="text-center">
          <h2 className="text-2xl font-bold">Test Run Not Found</h2>
          <p className="mt-2 text-muted-foreground">The test run data could not be parsed.</p>
        </div>
      </div>
    )
  }

  const back = view === journeyArtifactView ? undefined : authoringReturnTo(returnTo, testRun.targetProjectId)
  const completedJourneyRun = testRun.intent === 'QUALITY_JOURNEY' && testRun.status === 'COMPLETED'
  const rerun = completedJourneyRun
    ? await readHistoricalRerun({ testRunId: testRun.id, targetProjectId: testRun.targetProjectId })
    : null
  return (
    <>
      {back && (
        <Link href={back} className="app-focus mb-2 inline-block text-sm text-info underline">
          Back to Authoring
        </Link>
      )}
      <TestRunHeader initialTestRun={testRun} artifactView={view === journeyArtifactView} />

      <div className="flex min-w-0 flex-col gap-4">
        {typeof response.data === 'object' &&
          response.data !== null &&
          'reportVerificationNote' in response.data &&
          typeof response.data.reportVerificationNote === 'string' && (
            <p className="text-sm text-muted-foreground">{response.data.reportVerificationNote}</p>
          )}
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
        <TestRunDetails testRun={testRun} />
        {testRun.intent === 'QUALITY_JOURNEY' && (
          <NativeSourcePanel runId={testRun.runId} testRunId={testRun.id} projectId={testRun.targetProjectId} />
        )}

        <TestRunLogPanel runId={testRun.runId} projectId={testRun.targetProjectId} status={testRun.status} />
      </div>
    </>
  )
}
