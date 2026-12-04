export type ManagedProviderProgressKind = 'TURN_STARTED' | 'RESPONSE_STARTED'

export type ManagedWorkerProgressKind =
  | ManagedProviderProgressKind
  | 'ASSIGNMENT_PREPARED'
  | 'INSPECTING'
  | 'DISPATCHING'
  | 'CHECKING_RESPONSE'
  | 'RESULT_RECORDED'

export type ManagedProviderProgress = ManagedProviderProgressKind | { kind: 'COMMENTARY'; text: string }

export type ReportManagedProviderProgress = (update: ManagedProviderProgress) => void
