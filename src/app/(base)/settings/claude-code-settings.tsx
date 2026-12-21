'use client'

import {
  beginClaudeCodeConnection,
  cancelClaudeCodeConnection,
  disconnectClaudeCodeConnection,
  readClaudeCodeConnection,
} from '@/actions/provider-connection/claude-actions'
import type { ClaudeCodeConnectionStatus } from '@/services/provider-connection/claude-code-connection-service'

import { NativeProviderSettings } from './native-provider-settings'

const description: Record<ClaudeCodeConnectionStatus['state'], string> = {
  unavailable: 'Install Claude Code to connect this local app.',
  disconnected:
    'Connect Claude Code with your Claude account, or choose Anthropic Console for separate API billing. Claude Code handles sign-in and stores your credentials in Keychain.',
  authorizing: 'Finish sign-in in your browser. If you closed the tab, cancel sign-in here to try again.',
  connected: 'Connected with your Claude account. Claude Code determines plan access for Chat and Journeys.',
  failed: 'Claude Code could not finish sign-in. Try again.',
}

export function ClaudeCodeSettings({ initialStatus }: { initialStatus: ClaudeCodeConnectionStatus }) {
  return (
    <NativeProviderSettings
      initialStatus={initialStatus}
      provider="claude-code"
      name="Claude Code"
      description={description}
      setup={{ href: 'https://code.claude.com/docs/en/setup', label: 'Install Claude Code' }}
      read={readClaudeCodeConnection}
      connect={() => beginClaudeCodeConnection('account')}
      alternative={{ label: 'Connect via Console (API billing)', connect: () => beginClaudeCodeConnection('console') }}
      cancel={cancelClaudeCodeConnection}
      disconnect={disconnectClaudeCodeConnection}
    />
  )
}
