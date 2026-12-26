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
  unavailable: 'Set up a verified Grok Build CLI bundle on this computer to connect.',
  disconnected: 'Connect Grok Build for project lookups in chat.',
  authorizing: 'Finish sign-in in your browser. If you closed the tab, cancel sign-in here to try again.',
  connected: 'Connected. Open a project chat to review and send a Grok Build lookup.',
  failed: 'Grok Build could not finish sign-in. Try again.',
}

export function CursorSettings({ initialStatus }: { initialStatus: CursorConnectionStatus }) {
  return (
    <NativeProviderSettings
      initialStatus={initialStatus}
      provider="cursor"
      name="Grok Build"
      description={description}
      setup={{ href: 'https://cursor.com/docs/cli/installation', label: 'CLI installation guide on cursor.com' }}
      read={readCursorConnection}
      connect={beginCursorConnection}
      cancel={cancelCursorConnection}
      disconnect={disconnectCursorConnection}
    />
  )
}
