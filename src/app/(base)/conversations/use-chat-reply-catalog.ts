import { useEffect, useState } from 'react'

import { readChatReplyCatalog } from '@/actions/conversation/chat-reply-catalog-actions'
import {
  chatReplyProviderNames,
  type ChatReplyCatalog,
  type ChatReplySelection,
} from '@/lib/conversation/reply-selection'

import { providerSetupHint } from '../quality-journeys/journey-composer-settings'

type Provider = ChatReplySelection['provider']

function unavailableReason(provider: Provider, catalog: ChatReplyCatalog | undefined, loading: boolean) {
  const state = catalog?.[provider].state
  if (state === 'sign_in' || state === 'install') return providerSetupHint(provider)
  if (state === 'unsupported') return 'Unavailable on this host'
  return loading ? 'Loading models…' : 'Connection or model unavailable'
}

type Observations = Partial<Record<Provider, { value: string }[]>>

function rememberModels(previous: Observations, catalog: ChatReplyCatalog) {
  const next = { ...previous }
  for (const provider of Object.keys(chatReplyProviderNames) as Provider[]) {
    const { state, models } = catalog[provider]
    if (state === 'available') next[provider] = models
    if (state === 'unsupported' || state === 'install') next[provider] = []
  }
  return next
}

/** The providers and models to choose from. They are read while the picker is open. */
export function useChatReplyCatalog(projectId: string, refreshOnFocus = false) {
  const [catalog, setCatalog] = useState<ChatReplyCatalog>()
  const [observations, setObservations] = useState<Observations>({})
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!open && !refreshOnFocus) return
    let cancelled = false
    let timer: number | undefined
    let generation = 0
    async function refreshModels() {
      const request = ++generation
      const next = await readChatReplyCatalog(projectId).catch(() => undefined)
      if (cancelled || request !== generation) return
      if (next) {
        setObservations(current => rememberModels(current, next))
        setCatalog(next)
      }
      setLoading(Boolean(next?.refreshing))
      if (next?.refreshing) timer = window.setTimeout(refreshModels, 1000)
    }
    const check = () => {
      window.clearTimeout(timer)
      void refreshModels()
    }
    check()
    if (refreshOnFocus) window.addEventListener('focus', check)
    return () => {
      window.removeEventListener('focus', check)
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [projectId, open, refreshOnFocus])
  return {
    catalog,
    observations,
    loading,
    onOpenChange: (next: boolean) => {
      setOpen(next)
      setLoading(next)
    },
    unavailableProviders: Object.fromEntries(
      (Object.keys(chatReplyProviderNames) as Provider[])
        .filter(provider => !catalog?.[provider].models.length)
        .map(provider => [provider, unavailableReason(provider, catalog, loading)]),
    ),
  }
}
