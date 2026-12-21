'use client'

import { ArrowUpRight } from 'lucide-react'
import { useEffect, useState, useTransition } from 'react'

import {
  beginChatGptConnection,
  cancelChatGptConnection,
  disconnectChatGptConnection,
  readChatGptConnection,
  readChatGptProfiles,
  updateChatGptBackground,
} from '@/actions/provider-connection/chatgpt-actions'
import { Button, buttonVariants } from '@/components/ui/button'
import type { ChatGptProfile, ChatGptSettingsStatus } from '@/services/provider-connection/chatgpt-connection-service'

import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ProviderConnectionCard } from './provider-connection-card'

const stateLabel: Record<ChatGptSettingsStatus['state'], string> = {
  disconnected: 'Disconnected',
  disconnecting: 'Disconnecting',
  'disconnect-failed': 'Disconnect incomplete',
  'revocation-unconfirmed': 'Disconnected locally',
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
  disconnecting: 'Ending this ChatGPT session and removing local tokens.',
  'disconnect-failed':
    'AppraiseJS could not confirm local cleanup. Check secure storage and retry Disconnect. You can also disconnect AppraiseJS in ChatGPT Settings.',
  'revocation-unconfirmed':
    'Local tokens were removed. Remote revocation was not confirmed. Disconnect AppraiseJS in ChatGPT Settings.',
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
  return state === 'disconnecting' || state === 'awaiting-consent' || state === 'verifying' || state === 'starting'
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
  const [setup, setSetup] = useState({ titles: false, journeys: false })
  const choices = status.background ?? setup

  function changeBackground(operation: 'titles' | 'journeys', enabled: boolean) {
    const next = { ...choices, [operation]: enabled }
    if (!status.background) return setSetup(next)
    act(() => updateChatGptBackground({ grantId: status.grantId, ...next }))
  }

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
        setSetup({ titles: false, journeys: false })
        result = await beginChatGptConnection(selection, status.background ? undefined : setup)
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
        status.state === 'revocation-unconfirmed' ||
        status.state === 'disconnect-failed' ||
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
      {!waiting && !['review-mode', 'unavailable', 'disconnect-failed'].includes(status.state) && (
        <fieldset className="space-y-2 text-sm" disabled={busy}>
          <legend className="font-medium">Optional background use of your ChatGPT plan</legend>
          <p className="text-muted-foreground">
            These requests count toward your plan, even with the tab closed. Chat works with both off. Choices apply to
            this account on this running server. Uncheck here to stop future requests. Starting sign-in again or
            restarting the server resets both choices.
          </p>
          <label className="flex items-start gap-2">
            <input
              className="mt-1"
              type="checkbox"
              checked={choices.titles}
              onChange={event => changeBackground('titles', event.target.checked)}
            />
            <span>Suggest a Chat title after the first reply, using my message.</span>
          </label>
          <label className="flex items-start gap-2">
            <input
              className="mt-1"
              type="checkbox"
              checked={choices.journeys}
              onChange={event => changeBackground('journeys', event.target.checked)}
            />
            <span>
              Continue new ChatGPT Journeys I start while enabled. Run eligible analysis, discovery, scenario design,
              automation preparation and triage steps, including queued work, retries and resumes. Review and execution
              approvals still apply.
            </span>
          </label>
        </fieldset>
      )}
      {!waiting && status.state !== 'review-mode' && status.state !== 'disconnect-failed' && profiles.length > 0 && (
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
  const grantId = status.grantId
  const disconnect = grantId && (
    <DisconnectChatGpt key={grantId} busy={busy} disconnect={() => act(() => disconnectChatGptConnection(grantId))} />
  )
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
    case 'disconnect-failed':
      return disconnect
    case 'disconnecting':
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
          {disconnect}
        </div>
      )
  }
}

function DisconnectChatGpt({ busy, disconnect }: { busy: boolean; disconnect: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={busy} />}>Disconnect ChatGPT</DialogTrigger>
      <DialogContent>
        <DialogTitle>Disconnect the selected ChatGPT account?</DialogTitle>
        <DialogDescription>
          AppraiseJS will stop requests, ask ChatGPT to end this session and remove its local tokens. The account stays
          listed for future sign-in. Requests already sent may still count toward your plan.
        </DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setOpen(false)
              disconnect()
            }}
          >
            Disconnect
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
