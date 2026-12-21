'use server'

import {
  invalidateManagedJourneyProviderChoices,
  observeManagedJourneyProviderChoice,
} from '@/services/coordinator/app-managed-journey-provider-cache'
import { observeNativeJourneyConnection } from '@/services/coordinator/app-managed-journey-readiness'
import {
  cancelCursorSignIn,
  disconnectCursor,
  getCursorConnection,
  startCursorSignIn,
} from '@/services/provider-connection/cursor-connection-service'

function observeConnection(status: Awaited<ReturnType<typeof getCursorConnection>>) {
  observeManagedJourneyProviderChoice('CURSOR', observeNativeJourneyConnection('CURSOR', status))
  return status
}

export async function readCursorConnection() {
  return observeConnection(await getCursorConnection())
}

export async function beginCursorConnection(mode: 'browser' | 'api-key') {
  invalidateManagedJourneyProviderChoices('CURSOR')
  return observeConnection(await startCursorSignIn(mode))
}

export async function disconnectCursorConnection() {
  invalidateManagedJourneyProviderChoices('CURSOR')
  return observeConnection(await disconnectCursor())
}

export async function cancelCursorConnection(attemptId: string) {
  invalidateManagedJourneyProviderChoices('CURSOR')
  return observeConnection(await cancelCursorSignIn(attemptId))
}
