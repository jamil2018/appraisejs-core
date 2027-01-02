'use client'

import {
  createContext,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'

import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import type { ManagedWorkerProvider, ManagedWorkerEffort } from '@/lib/quality-journey/managed-worker-preferences'

type Mode = 'Chat' | 'Journey'

export type ComposerModel = {
  provider: ManagedWorkerProvider
  model: string | null
  effort?: ManagedWorkerEffort
  defaultModel?: string
}

type Settings = {
  selection: ComposerModel
  selectionExplicit: boolean
  savedModelDefault: boolean
  autonomy: JourneyAutonomy
  chatRouting?: {
    provider: ChatReplySelection['provider']
    // A Chat handoff without routing also preserves an explicit choice to turn it off.
    routing: ChatReplySelection['routing']
    primaryOnly: boolean
  }
}
type Draft = Settings & { text: string }

// Only the mode switch can initiate a transfer. Never put draft text in URLs or browser storage.
function createDraftTransfer() {
  const parked = new Map<string, Draft>()
  let active: { mode: Mode; projectId: string; field: HTMLTextAreaElement; settings: RefObject<Settings> } | undefined
  let pending: { projectId: string; destination: Mode; draft: Draft } | undefined
  return {
    park() {
      if (!active || active.field.disabled || active.field.readOnly || !active.field.value) return
      parked.set(active.projectId + active.mode, { ...active.settings.current, text: active.field.value })
    },
    transfer(projectId: string, destination: Mode) {
      pending = undefined
      if (!active || active.projectId !== projectId || active.field.disabled || active.field.readOnly) return
      pending = { projectId, destination, draft: { ...active.settings.current, text: active.field.value } }
    },
    register(
      projectId: string,
      mode: Mode,
      field: HTMLTextAreaElement,
      settings: RefObject<Settings>,
      restore: (draft: Draft) => void,
    ) {
      active = { projectId, mode, field, settings }
      const handoff = pending
      pending = undefined
      const key = projectId + mode
      const saved = parked.get(key)
      parked.delete(key)
      if (handoff?.projectId === projectId && handoff.destination === mode) restore(handoff.draft)
      else if (saved) restore(saved)
      return () => {
        if (active?.field === field) active = undefined
      }
    },
  }
}

const ComposerDraft = createContext<ReturnType<typeof createDraftTransfer> | null>(null)

export function ComposerDraftProvider({ children }: { children: ReactNode }) {
  const [transfer] = useState(createDraftTransfer)
  return <ComposerDraft.Provider value={transfer}>{children}</ComposerDraft.Provider>
}

export function useParkComposerDraft() {
  return useContext(ComposerDraft)?.park
}

export function useTransferComposerDraft() {
  return useContext(ComposerDraft)?.transfer
}

export function useComposerDraft(
  projectId: string,
  mode: Mode | undefined,
  field: RefObject<HTMLTextAreaElement | null>,
  settings: Settings,
  restore: (draft: Draft) => void,
) {
  const transfer = useContext(ComposerDraft)
  // A Journey keeps Chat routing local to this mounted composer, outside its saved brief.
  const [chatRouting, setChatRouting] = useState<Settings['chatRouting']>()
  const latest = useRef(settings)
  useLayoutEffect(() => {
    latest.current = mode === 'Journey' ? { ...settings, chatRouting } : settings
  }, [mode, settings, chatRouting])
  const applyDraft = useEffectEvent((draft: Draft) => {
    if (mode === 'Journey') setChatRouting(draft.chatRouting)
    // Carry deliberate changes across modes. Untouched mode-specific defaults belong to their own composer.
    if (!draft.selectionExplicit && (draft.savedModelDefault || settings.savedModelDefault)) {
      restore({
        ...settings,
        text: draft.text,
        autonomy: draft.autonomy,
        chatRouting: draft.chatRouting ?? settings.chatRouting,
      })
      return
    }
    restore(draft)
  })
  useLayoutEffect(() => {
    if (mode && field.current)
      return transfer?.register(projectId, mode, field.current, latest, draft => applyDraft(draft))
  }, [field, mode, projectId, transfer])
}
