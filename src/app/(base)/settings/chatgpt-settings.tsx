'use client'

import { ArrowUpRight } from 'lucide-react'
import { useEffect, useState, useTransition } from 'react'

import {
  beginChatGptConnection,
  cancelChatGptConnection,
  disconnectChatGptConnection,
  readChatGptConnection,
  readChatGptProfiles,
} from '@/actions/provider-connection/chatgpt-actions'
import { Button, buttonVariants } from '@/components/ui/button'
import type { ChatGptProfile, ChatGptSettingsStatus } from '@/services/provider-connection/chatgpt-connection-service'

import { ClearProviderConnection, ProviderConnectionCard } from './provider-connection-card'

const stateLabel: Record<ChatGptSettingsStatus['state'], string> = {
  disconnected: 'Disconnected',
  'awaiting-consent': 'Awaiting consent',
  starting: 'Connecting',
  verifying: 'Finishing sign-in',
  connected: 'Connected',
  expired: 'Renewal needed',
  'plan-permission-required': 'Permission needed',
  denied: 'Cancelled',
  'timed-out': 'Timed out',
  failed: 'Connection failed',
  unavailable: 'Unavailable',
  'storage-unavailable': 'Secure storage unavailable',
  'review-mode': 'Review mode',
}

const description: Record<ChatGptSettingsStatus['state'], string> = {
  disconnected: 'Connect an eligible ChatGPT account for this local installation.',
  'awaiting-consent': 'Finish sign-in in your browser. If you closed the tab, reopen it below or cancel sign-in.',
  starting: 'Checking secure storage before sign-in.',
  verifying: 'Finishing sign-in and checking secure storage.',
  connected: 'Account authorized. Return to Chat to ask for a reply or review a separate lookup.',
  expired: 'ChatGPT access needs renewal. Sign in again to reconnect.',
  'plan-permission-required': 'ChatGPT plan access was not granted. Review permissions when you reconnect.',
  denied: 'Sign-in was cancelled in ChatGPT.',
  'timed-out': 'The sign-in window expired. Start again from Appraise.',
  failed: 'ChatGPT sign-in could not be confirmed. Choose Connect ChatGPT to try again.',
  unavailable: 'Private credential storage is unavailable on this installation.',
  'storage-unavailable':
    'AppraiseJS couldn’t save or verify this connection in secure storage. Open AppraiseJS from your usual desktop session and check that your credential vault is available.',
  'review-mode': 'ChatGPT is unavailable in this review. To connect, open AI providers in your regular installation.',
}

function awaitingProvider(state: ChatGptSettingsStatus['state']) {
  return state === 'awaiting-consent' || state === 'verifying' || state === 'starting'
}

// Reserve a tab during the click. Never expose a consent URL until storage and the callback are ready.
function reserveConsentTab() {
  try {
    const tab = window.open('about:blank', '_blank')
    if (!tab) return
    tab.opener = null
    const page = tab.document
    page.title = 'Connecting ChatGPT'
    page.body.textContent = 'Preparing ChatGPT sign-in…'
    const referrer = page.createElement('meta')
    referrer.name = 'referrer'
    referrer.content = 'no-referrer'
    page.head.append(referrer)
    return (status?: ChatGptSettingsStatus) => {
      try {
        if (tab.closed || tab.document !== page) return
        if (status?.state === 'awaiting-consent') tab.location.replace(status.authorizationUrl)
        else tab.close()
      } catch {
        // A closed or repurposed tab leaves the manual consent link available.
      }
    }
  } catch {
    // Browser policy may block the new tab. The consent link still works.
  }
}

export function ChatGptSettings({
  initialStatus,
  profiles: initialProfiles,
}: {
  initialStatus: ChatGptSettingsStatus
  profiles: ChatGptProfile[]
}) {
  const [status, setStatus] = useState(initialStatus)
  const [profiles, setProfiles] = useState(initialProfiles)
  const [busy, startTransition] = useTransition()
  const [actionError, setActionError] = useState(false)
  const waiting = awaitingProvider(status.state)

  useEffect(() => {
    if (!waiting || busy) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const current = await readChatGptConnection()
        const stillWaiting = awaitingProvider(current.state)
        const updated = stillWaiting ? undefined : await readChatGptProfiles()
        if (!active) return
        setStatus(current)
        if (stillWaiting) timer = setTimeout(poll, 1800)
        if (updated) setProfiles(updated)
      } catch {
        if (active) setActionError(true)
      }
    }
    timer = setTimeout(poll, 1800)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [waiting, busy])

  function connect(selection?: string) {
    const finish = reserveConsentTab()
    act(async () => {
      let result: ChatGptSettingsStatus | undefined
      try {
        result = await beginChatGptConnection(selection)
        return result
      } finally {
        finish?.(result)
      }
    })
  }

  function act(action: () => Promise<ChatGptSettingsStatus>) {
    setActionError(false)
    startTransition(async () => {
      try {
        const updated = await action()
        setStatus(updated)
        if (!awaitingProvider(updated.state)) setProfiles(await readChatGptProfiles())
      } catch {
        setActionError(true)
      }
    })
  }

  return (
    <ProviderConnectionCard
      provider="chatgpt"
      name="ChatGPT"
      label={stateLabel[status.state]}
      attention={
        status.state === 'expired' ||
        status.state === 'plan-permission-required' ||
        status.state === 'storage-unavailable'
      }
      description={
        actionError ? 'Couldn’t check the connection. Refresh AI providers and try again.' : description[status.state]
      }
      account={'account' in status ? status.account : undefined}
      actions={<ChatGptControls status={status} busy={busy} act={act} connect={connect} />}
    >
      {!waiting && status.state !== 'review-mode' && profiles.length > 0 && (
        <details className="text-xs">
          <summary className="app-focus w-fit cursor-pointer rounded-md text-muted-foreground">Accounts</summary>
          <div className="mt-2 flex flex-wrap gap-2">
            {profiles.map(profile => (
              <Button
                key={profile.key}
                size="sm"
                variant="outline"
                disabled={busy || profile.selected}
                onClick={() => connect(profile.key)}
              >
                {profile.label}
                {profile.selected && ' · Selected'}
              </Button>
            ))}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => connect('new')}>
              Add account
            </Button>
          </div>
        </details>
      )}
    </ProviderConnectionCard>
  )
}

function ChatGptControls({
  status,
  busy,
  act,
  connect,
}: {
  connect: () => void
  status: ChatGptSettingsStatus
  busy: boolean
  act: (action: () => Promise<ChatGptSettingsStatus>) => void
}) {
  switch (status.state) {
    case 'awaiting-consent':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <a
            className={buttonVariants({ size: 'sm' })}
            href={status.authorizationUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-oai-siwc-button
          >
            Continue with ChatGPT <ArrowUpRight aria-hidden="true" />
          </a>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => act(() => cancelChatGptConnection(status.attemptId))}
          >
            Cancel sign-in
          </Button>
        </div>
      )
    case 'connected':
      return <ClearProviderConnection name="ChatGPT" disabled={busy} onClear={() => act(disconnectChatGptConnection)} />
    case 'starting':
    case 'verifying':
    case 'unavailable':
    case 'review-mode':
      return null
    default:
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => connect()}>
            {busy
              ? 'Working…'
              : status.state === 'plan-permission-required'
                ? 'Review ChatGPT permissions'
                : status.state === 'expired'
                  ? 'Reconnect ChatGPT'
                  : 'Connect ChatGPT'}
          </Button>
          {status.state !== 'disconnected' && status.state !== 'storage-unavailable' && (
            <ClearProviderConnection name="ChatGPT" disabled={busy} onClear={() => act(disconnectChatGptConnection)} />
          )}
        </div>
      )
  }
}
