'use client'

import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'

import type { submitConversationMessage } from '@/actions/conversation/conversation-actions'
import type { ChatReplyProgress } from '@/services/conversation/chat-reply-progress'

import { ChatReplyMarkdown } from './chat-reply-markdown'
import { assistantMessageClass, userMessageClass } from './conversation-message-styles'

export type LiveChatTurn = {
  prompt: string
  provider: string
  text?: string
  status?: 'account' | 'models' | 'waiting' | 'responding' | 'interrupted'
  savedPromptId?: string
  source?: 'appraise'
}

const TurnContext = createContext<{
  turn: LiveChatTurn | null
  setTurn: Dispatch<SetStateAction<LiveChatTurn | null>>
} | null>(null)

export function useChatLiveTurn() {
  return useContext(TurnContext)
}

export function ChatLiveTurnProvider({ children }: { children: ReactNode }) {
  const [turn, setTurn] = useState<LiveChatTurn | null>(null)
  return <TurnContext.Provider value={{ turn, setTurn }}>{children}</TurnContext.Provider>
}

export function ChatThreadHeader({
  title,
  projectName,
  children,
}: {
  title?: string
  projectName: string
  children?: ReactNode
}) {
  const live = useChatLiveTurn()?.turn
  const heading = title ?? live?.prompt.replace(/\s+/g, ' ').slice(0, 100)
  if (!heading) return null
  return (
    <header className="flex min-h-12 min-w-0 max-w-[50rem] items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="truncate text-base font-medium leading-6" title={heading}>
          {heading}
        </h1>
        <p className="truncate text-xs text-muted-foreground" title={projectName}>
          {projectName}
        </p>
      </div>
      {children}
    </header>
  )
}

export function ChatLiveTurn({ savedPromptIds }: { savedPromptIds?: string[] }) {
  const turn = useChatLiveTurn()?.turn
  if (!turn || (turn.savedPromptId && savedPromptIds?.includes(turn.savedPromptId))) return null
  return (
    <div className="space-y-5" data-chat-live-turn="">
      <p className={userMessageClass}>
        <span className="sr-only">You </span>
        {turn.prompt}
      </p>
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground empty:sr-only" role="status">
          {turn.status === 'account' && `Checking ${turn.provider} connection…`}
          {turn.status === 'models' && 'Checking selected model…'}
          {turn.status === 'waiting' && 'Waiting for reply…'}
          {turn.status === 'responding' && 'Responding…'}
          {turn.status === 'interrupted' && 'Reply interrupted. Delivery could not be confirmed.'}
          {!turn.status && turn.text && (turn.source === 'appraise' ? 'Appraise' : turn.provider + ' reply')}
        </p>
        {turn.text &&
          (turn.source === 'appraise' ? (
            <p className={assistantMessageClass}>{turn.text}</p>
          ) : (
            <ChatReplyMarkdown text={turn.text} />
          ))}
      </div>
    </div>
  )
}

type SendResult = Awaited<ReturnType<typeof submitConversationMessage>>

export async function streamChatSend(
  projectId: string,
  input: Parameters<typeof submitConversationMessage>[0],
  onProgress: (event: ChatReplyProgress) => void,
  signal?: AbortSignal,
): Promise<SendResult> {
  const response = await fetch('/api/conversations/send?' + new URLSearchParams({ project: projectId }), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  })
  if (!response.ok || !response.body) throw new Error('Chat delivery could not be confirmed.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Error('Chat delivery ended before confirmation.')
      pending += decoder.decode(value, { stream: true })
      const frames = pending.split('\n')
      pending = frames.pop() ?? ''
      for (const frame of frames) {
        const event = JSON.parse(frame) as
          ChatReplyProgress | { kind: 'result'; result: SendResult } | { kind: 'unconfirmed' }
        if (event.kind === 'result') return event.result
        if (event.kind === 'unconfirmed') throw new Error('Chat delivery could not be confirmed.')
        onProgress(event)
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
