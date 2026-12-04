import { ServiceError } from '@/services/shared/errors'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'

export async function ReportTraceNotice(scope: {
  runId: string
  expectedTestRunId: string
  expectedTargetProjectId: string
}) {
  const reason = await new TestRunArtifactAccessService().readTraceWithheldReason(scope).catch(error => {
    if (error instanceof ServiceError && [404, 409].includes(error.statusCode)) return null
    throw error
  })
  if (reason !== 'sensitive-edit-input') return null
  return (
    <p className="mt-1 text-sm text-muted-foreground">
      Browser trace unavailable for this run because it includes sensitive text edits.
    </p>
  )
}
