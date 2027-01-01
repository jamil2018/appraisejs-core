import { useEffect, useRef, useState } from 'react'

import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { readEventLines } from '@/lib/event-lines'
import { defaultManagedWorkerModel } from '@/lib/quality-journey/managed-worker-preferences'
import {
  MAX_CHAT_ENTRIES,
  withStep,
  type ActionChatEntry,
  type ActionChatEvent,
  type ActionChatRequest,
} from '@/lib/step-definition/action-chat'
import type { ActionDraft } from './use-action-draft'

/** What the chat needs to know about the project and its AI providers. */
export type ActionAgentSetup = {
  projectId: string
  selection?: ChatReplySelection
  setupNeeded: boolean
}

const lost: ActionChatEntry = {
  who: 'agent',
  text: 'The connection to AppraiseJS was lost. Reload the page to see what was saved.',
}

async function* sendToAgent(request: ActionChatRequest, signal: AbortSignal) {
  const response = await fetch('/api/actions/agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
  yield* readEventLines<ActionChatEvent>(response)
}

/** The chat that makes the action. It lives beside the draft, so it goes on while the person looks at the code. */
export function useActionChat(
  draft: ActionDraft,
  { projectId, selection }: ActionAgentSetup,
  saved: ActionChatEntry[],
) {
  const [entries, setEntries] = useState(saved)
  // A reply can save several drafts while fixing its code. Present only its final result.
  const [hasResult, setHasResult] = useState(Boolean(draft.savedDraft && saved.length))
  const [prompt, setPrompt] = useState('')
  const [doing, setDoing] = useState<string | null>(null)
  const [provider, setProvider] = useState<ChatReplySelection>(
    selection ?? { provider: 'CHATGPT', model: defaultManagedWorkerModel.CHATGPT },
  )
  const sending = useRef(false)
  const replyId = useRef<string | null>(null)
  const page = useRef<AbortController | null>(null)
  useEffect(() => () => page.current?.abort(), [])

  const add = (entry: ActionChatEntry) => setEntries(current => [...current, entry])
  const follow = (event: ActionChatEvent) => {
    if (event.kind === 'doing') setDoing(event.text)
    if (event.kind === 'step') setEntries(current => withStep(current, event.step))
    if (event.kind === 'entry') add(event.entry)
    if (event.kind === 'draft') draft.adopt(event)
    return event.kind === 'done'
  }

  const work = async (request: ActionChatRequest) => {
    const left = (page.current = new AbortController())
    replyId.current = request.replyId
    draft.setAgentWorking(true)
    let done = false
    let receivedDraft = false
    try {
      for await (const event of sendToAgent(request, left.signal)) {
        if (event.kind === 'draft') receivedDraft = true
        done = follow(event)
      }
    } catch {
      done = false
    } finally {
      if (!done && !left.signal.aborted) add(lost)
      if (receivedDraft) setHasResult(true)
      setDoing(null)
      draft.setAgentWorking(false)
      replyId.current = null
      sending.current = false
    }
  }

  /** False when the message wasn't sent, so the person keeps what they wrote. */
  const send = async (text: string, allowChanges = false) => {
    if (sending.current || draft.work || !text.trim()) return false
    sending.current = true
    const ready = await draft.prepareForAgent()
    if (!ready) {
      sending.current = false
      return false
    }
    const all = [...entries, { who: 'you' as const, text: text.trim() }]
    setEntries(all)
    void work({
      ...ready,
      ...draft.target,
      environmentId: draft.usesPage ? draft.target.environmentId : '',
      projectId,
      replyId: crypto.randomUUID(),
      selection: provider,
      entries: all.slice(-MAX_CHAT_ENTRIES),
      allowChanges,
    })
    return true
  }

  const stop = () => {
    if (!replyId.current) return
    setDoing('Stopping…')
    void fetch(`/api/actions/agent?${new URLSearchParams({ reply: replyId.current })}`, { method: 'DELETE' })
  }

  return {
    hasResult,
    prompt,
    setPrompt,
    busy: draft.work === 'agent',
    doing,
    entries,
    projectId,
    provider,
    send,
    setProvider,
    stop,
  }
}

export type ActionChat = ReturnType<typeof useActionChat>
