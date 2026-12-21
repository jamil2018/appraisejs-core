'use server'

import type { ClaudeLogin } from '@/services/provider-connection/claude-code-auth'
import {
  invalidateManagedJourneyProviderChoices,
  observeManagedJourneyProviderChoice,
} from '@/services/coordinator/app-managed-journey-provider-cache'
import { observeNativeJourneyConnection } from '@/services/coordinator/app-managed-journey-readiness'
import {
  cancelClaudeCodeSignIn,
  disconnectClaudeCode,
  getClaudeCodeConnection,
  startClaudeCodeSignIn,
} from '@/services/provider-connection/claude-code-connection-service'

function observeConnection(status: Awaited<ReturnType<typeof getClaudeCodeConnection>>) {
  observeManagedJourneyProviderChoice('CLAUDE_CODE', observeNativeJourneyConnection('CLAUDE_CODE', status))
  return status
}

export async function readClaudeCodeConnection() {
  return observeConnection(await getClaudeCodeConnection())
}

export async function beginClaudeCodeConnection(method: ClaudeLogin) {
  if (method !== 'account' && method !== 'console') throw new Error('Choose a Claude Code sign-in method.')
  invalidateManagedJourneyProviderChoices('CLAUDE_CODE')
  return observeConnection(await startClaudeCodeSignIn(method))
}

export async function disconnectClaudeCodeConnection() {
  invalidateManagedJourneyProviderChoices('CLAUDE_CODE')
  return observeConnection(await disconnectClaudeCode())
}

export async function cancelClaudeCodeConnection(attemptId: string) {
  invalidateManagedJourneyProviderChoices('CLAUDE_CODE')
  return observeConnection(await cancelClaudeCodeSignIn(attemptId))
}
