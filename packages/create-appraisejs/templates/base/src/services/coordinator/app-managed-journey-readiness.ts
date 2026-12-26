import { inspectManagedCodexPrerequisites } from '@/lib/quality-journey/codex-app-server/managed-analysis-sender'
import { AI_PROVIDERS_PATH } from '@/lib/project-scope'
import { isChatGptConnectionSupported } from '@/services/provider-connection/chatgpt-connection-service'
import { readChatGptJourneyConnection } from './chatgpt-journey-sender'
import { managedWorkerProviderLabels } from '@/lib/quality-journey/managed-worker-preferences'
import { getClaudeCodeConnection } from '@/services/provider-connection/claude-code-connection-service'
import type { ClaudeCodeConnectionStatus } from '@/services/provider-connection/claude-code-connection-service'
import {
  getCursorConnection,
  type CursorConnectionStatus,
} from '@/services/provider-connection/cursor-connection-service'

import { managedJourneyProviderEnabled, type ManagedJourneyProvider } from './app-managed-provider-sender'

export type ManagedJourneyProviderReadiness = {
  provider: ManagedJourneyProvider
  ready: boolean
  state: 'ready' | 'sign_in' | 'install' | 'unavailable' | 'check_connection'
  reason: string | null
  actionLabel: string | null
  settingsHref: string
  connectionStatus?: ClaudeCodeConnectionStatus | CursorConnectionStatus
}

type Scope = { targetProjectId: string; returnTo?: string }
export type ManagedJourneyProviderObservation = Omit<ManagedJourneyProviderReadiness, 'provider' | 'settingsHref'>

function setupHref(scope: Scope, provider: ManagedJourneyProvider) {
  const params = new URLSearchParams({
    provider: provider === 'CHATGPT' ? 'chatgpt' : provider,
    project: scope.targetProjectId,
  })
  if (scope.returnTo) params.set('returnTo', scope.returnTo)
  return provider === 'CHATGPT' ? `${AI_PROVIDERS_PATH}?${params}` : `/settings/agent-setup?${params}`
}

export function presentManagedJourneyProviderReadiness(
  scope: Scope,
  provider: ManagedJourneyProvider,
  observation: ManagedJourneyProviderObservation,
): ManagedJourneyProviderReadiness {
  return { ...observation, provider, settingsHref: setupHref(scope, provider) }
}

function view(
  state: ManagedJourneyProviderReadiness['state'],
  reason: string | null,
  actionLabel: string | null,
): ManagedJourneyProviderObservation {
  return { ready: state === 'ready', state, reason, actionLabel }
}

export function observeNativeJourneyConnection(
  provider: 'CLAUDE_CODE' | 'CURSOR',
  connectionStatus: ClaudeCodeConnectionStatus | CursorConnectionStatus,
): ManagedJourneyProviderObservation {
  const label = managedWorkerProviderLabels[provider]
  if (!managedJourneyProviderEnabled(provider))
    return view('unavailable', `${label} is not available for Journeys in this workspace.`, 'See options')
  let result: ManagedJourneyProviderObservation
  if (connectionStatus.hostUnsupported)
    result = view('unavailable', connectionStatus.message ?? `${label} cannot connect on this computer.`, 'See options')
  else if (connectionStatus.state === 'unavailable')
    result = view('install', `${label} needs setup on this computer.`, `Set up ${label}`)
  else if (connectionStatus.state === 'connected') result = view('ready', null, null)
  else if (connectionStatus.state === 'disconnected' || connectionStatus.state === 'authorizing')
    result = view('sign_in', `${label} needs your sign-in.`, `Sign in to ${label}`)
  else result = view('check_connection', `${label} needs attention before it can work on Journeys.`, `Check ${label}`)
  return { ...result, connectionStatus }
}

export async function getManagedJourneyProviderObservation(
  provider: ManagedJourneyProvider,
): Promise<ManagedJourneyProviderObservation> {
  if (provider === 'CHATGPT') {
    if (!isChatGptConnectionSupported())
      return view('unavailable', 'ChatGPT is unavailable on this host or in this review.', null)
    return (await readChatGptJourneyConnection())
      ? view('ready', null, null)
      : view('sign_in', 'Connect ChatGPT in Integrations → AI providers.', 'Connect ChatGPT')
  }
  if (provider !== 'CODEX') {
    const connectionStatus = managedJourneyProviderEnabled(provider)
      ? await (provider === 'CURSOR' ? getCursorConnection() : getClaudeCodeConnection()).catch(() => ({
          state: 'failed' as const,
        }))
      : { state: 'unavailable' as const }
    return observeNativeJourneyConnection(provider, connectionStatus)
  }

  const observed = await inspectManagedCodexPrerequisites().catch(() => ({ state: 'executable_unavailable' as const }))
  switch (observed.state) {
    case 'candidate':
      return view('ready', null, null)
    case 'credential_missing':
      return view('sign_in', 'Codex needs your sign-in.', 'Sign in to Codex')
    case 'credential_unusable':
      return view('check_connection', 'Codex needs attention before it can work on Journeys.', 'Check Codex')
    case 'executable_unavailable':
      if (process.platform === 'win32')
        return view('unavailable', 'Saved Codex Journeys can only continue on a Mac.', 'See options')
      return view('install', 'Codex needs an updated ChatGPT desktop app on this computer.', 'Set up Codex')
  }
}

/** Read-only preflight. A role still rechecks its provider before claiming or dispatching work. */
export async function getManagedJourneyReadinessForProvider(
  scope: Scope,
  provider: ManagedJourneyProvider,
): Promise<ManagedJourneyProviderReadiness> {
  return presentManagedJourneyProviderReadiness(scope, provider, await getManagedJourneyProviderObservation(provider))
}

export async function getManagedJourneyProviderReadiness(
  scope: Scope,
): Promise<Record<ManagedJourneyProvider, ManagedJourneyProviderReadiness>> {
  const [CHATGPT, CODEX, CLAUDE_CODE, CURSOR] = await Promise.all([
    getManagedJourneyReadinessForProvider(scope, 'CHATGPT'),
    getManagedJourneyReadinessForProvider(scope, 'CODEX'),
    getManagedJourneyReadinessForProvider(scope, 'CLAUDE_CODE'),
    getManagedJourneyReadinessForProvider(scope, 'CURSOR'),
  ])
  return { CHATGPT, CODEX, CLAUDE_CODE, CURSOR }
}
