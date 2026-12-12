import type { JourneyRuntimeStatus } from './runtime-status'

export function journeyStageName(stage: string) {
  switch (stage) {
    case 'INTAKE':
      return 'Brief'
    case 'DISCOVERY':
      return 'Inspection'
    case 'SCENARIO_DESIGN':
    case 'SCENARIO_REVIEW':
      return 'Scenarios'
    case 'AUTOMATION':
      return 'Test preparation'
    case 'EXECUTION':
      return 'Test run'
    case 'TRIAGE':
    case 'REPORT_REVIEW':
    case 'CLOSED':
      return 'Results'
    default:
      return 'Requirements'
  }
}

export function projectJourneyPresentation({
  stage,
  status,
  runtimeStatus,
  preparationReady,
}: {
  stage: string
  status: string
  runtimeStatus?: JourneyRuntimeStatus | null
  preparationReady?: boolean
}) {
  const stageLabel = journeyStageName(stage)
  const statusLabel = summaryStatus(stage, status, runtimeStatus, preparationReady)
  const compactLabel = statusLabel === 'Active' ? stageLabel : stageLabel + ' · ' + statusLabel
  return { stageLabel, statusLabel, compactLabel, preparationReady: statusLabel === 'Ready to run' }
}

type JourneyStatusLabel = 'Complete' | 'Paused' | 'Needs attention' | 'Ready to run' | 'Ready for review' | 'Active'

function summaryStatus(
  stage: string,
  status: string,
  runtimeStatus?: JourneyRuntimeStatus | null,
  ready?: boolean,
): JourneyStatusLabel {
  if (status === 'CLOSED' || stage === 'CLOSED') return 'Complete'
  if (status === 'PAUSED') return 'Paused'
  if (runtimeStatus === 'RECOVERY' || runtimeStatus === 'BLOCKED') return 'Needs attention'
  if (stage === 'AUTOMATION' && ready) return 'Ready to run'
  return stage.endsWith('_REVIEW') ? 'Ready for review' : 'Active'
}

export type JourneyPresentation = ReturnType<typeof projectJourneyPresentation>
