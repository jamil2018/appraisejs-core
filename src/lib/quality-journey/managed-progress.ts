// Scenario portfolios can take longer than one chat turn. The pool allows extra time for child cleanup.
export function grokJourneyDeadlineMs(role?: string) {
  return role === 'TEST_SCENARIO_DESIGNER' ? 300_000 : 180_000
}

export type ManagedProviderProgressKind =
  | 'VERIFYING_ACCOUNT'
  | 'RUNTIME_STARTING'
  | 'RUNTIME_REUSED'
  | 'SENDING_REQUEST'
  | 'REQUEST_SENT'
  | 'TURN_STARTED'
  | 'RESPONSE_STARTED'

export type ManagedWorkerProgressKind =
  | ManagedProviderProgressKind
  | 'ASSIGNMENT_PREPARED'
  | 'INSPECTING'
  | 'DISPATCHING'
  | 'CHECKING_RESPONSE'
  | 'RESULT_RECORDED'

export type ManagedProviderProgress = ManagedProviderProgressKind | { kind: 'COMMENTARY'; text: string }

export type ReportManagedProviderProgress = (update: ManagedProviderProgress) => void
