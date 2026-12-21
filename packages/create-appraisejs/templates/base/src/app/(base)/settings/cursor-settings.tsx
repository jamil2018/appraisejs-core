'use client'

import {
  beginCursorConnection,
  cancelCursorConnection,
  disconnectCursorConnection,
  readCursorConnection,
} from '@/actions/provider-connection/cursor-actions'
import type { CursorConnectionStatus } from '@/services/provider-connection/cursor-connection-service'

import { NativeProviderSettings } from './native-provider-settings'

const description: Record<CursorConnectionStatus['state'], string> = {
  unavailable: 'Install the Grok Build SDK and its matching platform package on Node.js 22.13 or newer.',
  disconnected:
    'Choose how to pay for Chat and Journeys. Browser sign-in requires an eligible paid Grok Build plan. Grok or SuperGrok alone does not qualify. A user API key bills its owner’s plan.',
  authorizing: 'Finish sign-in in your browser. If you closed the tab, cancel sign-in here to try again.',
  connected: 'Connected to Grok Build.',
  failed: 'Grok Build could not finish sign-in. Try again.',
}

export function CursorSettings({ initialStatus }: { initialStatus: CursorConnectionStatus }) {
  return (
    <NativeProviderSettings
      initialStatus={initialStatus}
      provider="cursor"
      name="Grok Build"
      description={description}
      setup={{ href: 'https://docs.grok.com/build/agents-window/sdk/typescript', label: 'Grok Build SDK setup' }}
      read={readCursorConnection}
      connect={() => beginCursorConnection('browser')}
      connectLabel="Sign in with Grok Build"
      alternative={{ label: 'Use my CURSOR_API_KEY', connect: () => beginCursorConnection('api-key') }}
      note="The agent runs locally. Grok Build processes prompts remotely. Browser sign-in creates a user key. Appraise forgets your selection on restart or disconnect. Revoke keys in your provider dashboard."
      cancel={cancelCursorConnection}
      disconnect={disconnectCursorConnection}
    />
  )
}
