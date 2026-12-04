import { readReportFailureExplanation } from '@/services/report/failure-explanation'
import { FailureExplanationCard } from './failure-explanation-card'

export async function FailureExplanation({
  reportId,
  reportStepId,
  targetProjectId,
  artifactView,
}: {
  reportId: string
  reportStepId: string
  targetProjectId: string
  artifactView: boolean
}) {
  const view = await readReportFailureExplanation({ reportId, reportStepId, targetProjectId })
  return (
    <FailureExplanationCard
      view={view}
      projectId={targetProjectId}
      reportId={reportId}
      reportStepId={reportStepId}
      artifactView={artifactView}
    />
  )
}
