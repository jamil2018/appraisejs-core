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

/** The providers and models to choose from. They are read while the picker is open. */
export function useChatReplyCatalog(projectId: string) {
  const [catalog, setCatalog] = useState<ChatReplyCatalog>()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    let timer: number | undefined
    async function refreshModels() {
      const next = await readChatReplyCatalog(projectId).catch(() => undefined)
      if (cancelled) return
      setCatalog(next)
      setLoading(Boolean(next?.refreshing))
      if (next?.refreshing) timer = window.setTimeout(refreshModels, 1000)
    }
    void refreshModels()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [projectId, open])
  return {
    catalog,
    loading,
    onOpenChange: (next: boolean) => {
      setOpen(next)
      if (next) setLoading(true)
    },
    unavailableProviders: Object.fromEntries(
      (Object.keys(chatReplyProviderNames) as Provider[])
        .filter(provider => !catalog?.[provider].models.length)
        .map(provider => [provider, unavailableReason(provider, catalog, loading)]),
    ),
  }
}
