import { readReportFailureExplanation } from '@/services/report/failure-explanation'
import type { reportStepEvidenceHref } from '@/lib/report-step-evidence'
import { FailureExplanationCard } from './failure-explanation-card'

export async function FailureExplanation({
  reportId,
  reportStepId,
  targetProjectId,
  artifactView,
  evidenceScope,
}: {
  reportId: string
  reportStepId: string
  targetProjectId: string
  artifactView: boolean
  evidenceScope?: Parameters<typeof reportStepEvidenceHref>[3]
}) {
  const view = await readReportFailureExplanation({ reportId, reportStepId, targetProjectId })
  return (
    <FailureExplanationCard
      view={view}
      projectId={targetProjectId}
      reportId={reportId}
      reportStepId={reportStepId}
      artifactView={artifactView}
      evidenceScope={evidenceScope}
    />
  )
}
