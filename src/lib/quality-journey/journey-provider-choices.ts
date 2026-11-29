import type { ManagedJourneyProviderReadiness } from '@/services/coordinator/app-managed-journey-readiness'

import type { ManagedWorkerModelOption, ManagedWorkerProvider } from './managed-worker-preferences'

export type JourneyProviderChoiceScope = { targetProjectId: string; returnTo?: string }

export type JourneyProviderChoices = {
  readiness: Partial<Record<ManagedWorkerProvider, Omit<ManagedJourneyProviderReadiness, 'connectionStatus'>>>
  availableModels: Partial<Record<ManagedWorkerProvider, ManagedWorkerModelOption[]>>
  refreshing: boolean
}
