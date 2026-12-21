'use client'

import { useEffect, useState, useTransition } from 'react'

import { Button } from '@/components/ui/button'

import { ClearProviderConnection, ProviderConnectionCard } from './provider-connection-card'

const stateLabel = {
  unavailable: 'Unavailable',
  disconnected: 'Disconnected',
  authorizing: 'Connecting',
  connected: 'Connected',
  failed: 'Connection failed',
}

export type NativeProviderStatus = {
  state: 'unavailable' | 'disconnected' | 'authorizing' | 'connected' | 'failed'
  preparing?: true
  attemptId?: string
  message?: string
  requiresDisconnect?: true
}

type SettingsProps<T extends NativeProviderStatus> = {
  initialStatus: T
  name: string
  provider: 'claude-code' | 'cursor'
  description: Record<NativeProviderStatus['state'], string>
  setup: { href: string; label: string }
  read: () => Promise<T>
  connect: () => Promise<T>
  alternative?: { label: string; connect: () => Promise<T> }
  cancel: (attemptId: string) => Promise<T>
  disconnect: () => Promise<T>
}

function useNativeProviderStatus<T extends NativeProviderStatus>(props: SettingsProps<T>) {
  const { read } = props
  const [status, setStatus] = useState(props.initialStatus)
  const [busy, startTransition] = useTransition()
  const [actionError, setActionError] = useState(false)

  useEffect(() => {
    if (status.state !== 'authorizing' || busy) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      const updated = await read().catch(() => undefined)
      if (!active) return
      if (!updated) return setActionError(true)
      setStatus(updated)
      if (updated.state === 'authorizing') timer = setTimeout(poll, updated.preparing ? 350 : 1800)
    }
    timer = setTimeout(poll, status.preparing ? 350 : 1800)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [status.state, status.preparing, busy, read])

  function act(action: () => Promise<T>) {
    setActionError(false)
    startTransition(async () => {
      try {
        setStatus(await action())
      } catch {
        setActionError(true)
      }
    })
  }

  return { status, busy, actionError, act }
}

function SetupLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      className="app-focus inline-block rounded-md text-xs text-primary underline"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {label}
    </a>
  )
}

const connectableStates = new Set<NativeProviderStatus['state']>(['disconnected', 'failed'])

function ConnectionControl<T extends NativeProviderStatus>({
  status,
  busy,
  act,
  connect,
  alternative,
  cancel,
  disconnect,
  name,
}: Pick<SettingsProps<T>, 'connect' | 'alternative' | 'cancel' | 'disconnect' | 'name'> & {
  status: T
  busy: boolean
  act: (action: () => Promise<T>) => void
}) {
  const attemptId = status.attemptId
  if (status.state === 'authorizing' && attemptId) {
    return (
      <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => cancel(attemptId))}>
        {busy ? 'Cancelling…' : 'Cancel sign-in'}
      </Button>
    )
  }
  if (status.state === 'connected' || status.requiresDisconnect) {
    return <ClearProviderConnection name={name} disabled={busy} onClear={() => act(disconnect)} />
  }
  if (!connectableStates.has(status.state)) return null
  const primary = (
    <Button size="sm" disabled={busy} onClick={() => act(connect)}>
      {busy ? `Preparing ${name}…` : `Connect ${name}`}
    </Button>
  )
  if (!alternative) return primary
  return (
    <div className="flex flex-col gap-2">
      {primary}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => act(alternative.connect)}>
        {alternative.label}
      </Button>
    </div>
  )
}

export function NativeProviderSettings<T extends NativeProviderStatus>(props: SettingsProps<T>) {
  const { status, busy, actionError, act } = useNativeProviderStatus(props)
  return (
    <ProviderConnectionCard
      provider={props.provider}
      name={props.name}
      label={status.requiresDisconnect && status.state !== 'connected' ? 'Action needed' : stateLabel[status.state]}
      attention={status.requiresDisconnect && status.state !== 'connected'}
      description={
        actionError
          ? `Couldn’t check ${props.name}. Refresh AI providers and try again.`
          : status.preparing || (busy && connectableStates.has(status.state) && !status.requiresDisconnect)
            ? `Preparing ${props.name}… Sign-in will open automatically.`
            : status.state === 'authorizing' && !status.attemptId
              ? 'Checking your connection…'
              : status.message || props.description[status.state]
      }
      actions={
        <ConnectionControl
          status={status}
          busy={busy}
          act={act}
          connect={props.connect}
          alternative={props.alternative}
          cancel={props.cancel}
          disconnect={props.disconnect}
          name={props.name}
        />
      }
    >
      {status.state === 'unavailable' && <SetupLink {...props.setup} />}
    </ProviderConnectionCard>
  )
}
