'use client'

import { workspaceTitle } from '@/lib/conversation/workspace-title'
import { AgentWorking, type AgentWork } from '@/components/agent-activity/agent-activity'
import { ChatActivityLog } from './chat-activity-log'
import {
  createContext,
  useContext,
  useState,
  useEffect,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'

import type { submitConversationMessage } from '@/actions/conversation/conversation-actions'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
import { ProviderIcon } from '../quality-journeys/journey-composer-settings'
import type {
  ChatActivity,
  ChatReplyProgress,
  CompletedChatActivity,
} from '@/services/conversation/chat-reply-progress'

import { ChatReplyMarkdown } from './chat-reply-markdown'
import { displayChatModel, ProviderLabel, UserMessage } from './chat-message-labels'
import { assistantMessageClass } from './conversation-message-styles'

export type LiveChatTurn = {
  prompt: string
  provider: string
  model?: string
  providerId: ChatReplySelection['provider']
  startedAt: number
  text?: string
  status?: ChatActivity | 'sending' | 'account' | 'models' | 'waiting' | 'responding' | 'interrupted'
  completed?: CompletedChatActivity[]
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
  provider,
  projectName,
  children,
}: {
  title?: string
  provider?: ChatReplySelection['provider']
  projectName: string
  children?: ReactNode
}) {
  const live = useChatLiveTurn()?.turn
  const heading = title ?? (live && workspaceTitle(live.prompt))
  const selected = live?.providerId ?? provider
  if (!heading) return null
  return (
    <header className="flex min-h-12 min-w-0 max-w-[50rem] items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 aria-label={heading} className="flex items-center gap-2 text-base font-medium leading-6" title={heading}>
          {selected && <ProviderIcon provider={selected} label />}
          <span className="truncate">{heading}</span>
        </h1>
        <p className="truncate text-xs text-muted-foreground" title={projectName}>
          {projectName}
        </p>
      </div>
      {children}
    </header>
  )
}

type ActiveStage = Exclude<LiveChatTurn['status'], 'interrupted' | undefined>

// A topic hint describes the question only. Only a validated tool event
// can announce that Appraise is counting, reading or searching records.
function questionLabel(prompt: string) {
  const scenarios = /\b(?:scenarios?|test cases?)\b/i.test(prompt)
  const reports = /\breports?\b/i.test(prompt)
  if (scenarios && !reports) return 'Looking into test scenarios…'
  if (reports && !scenarios) return 'Looking into test reports…'
  return 'Working on your request…'
}

function ChatActivityRow({ turn, stage }: { turn: LiveChatTurn; stage: ActiveStage }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(
      () => setSeconds(Math.max(0, Math.floor((Date.now() - turn.startedAt) / 1000))),
      1000,
    )
    return () => window.clearInterval(timer)
  }, [turn.startedAt])
  const steps = {
    sending: ['connect', 'Sending message…'],
    account: ['connect', 'Checking connection…'],
    models: ['verify', 'Checking selected model…'],
    waiting: ['connect', 'Calling ' + turn.provider + '…'],
    starting: ['connect', 'Starting ' + turn.provider + '…'],
    working: ['search', questionLabel(turn.prompt)],
    delegating: ['connect', 'Consulting the secondary model…'],
    synthesizing: ['write', 'Combining the analyses…'],
    discovering: ['search', 'Finding the right Appraise tools…'],
    query: ['query', 'Preparing a project query…'],
    interface: ['layout', 'Building the interactive view…'],
    counting: ['query', 'Counting saved test scenarios…'],
    reports: ['search', 'Reading saved reports…'],
    outcomes: ['write', 'Summarizing recent test runs…'],
    studio: ['query', 'Checking Studio inventory…'],
    searching: ['search', 'Searching project records…'],
    scenario: ['search', 'Reading the saved scenario…'],
    run: ['verify', 'Checking the test run…'],
    journey: ['verify', 'Checking Journey progress…'],
    review: ['search', 'Finding saved reviews…'],
    responding: [
      turn.source === 'appraise' ? 'verify' : 'write',
      turn.source === 'appraise' ? 'Reviewing results…' : 'Writing reply…',
    ],
  } as const satisfies Record<ActiveStage, readonly [AgentWork, string]>
  const [kind, label] = steps[stage]
  return (
    <div data-chat-activity={stage} className="space-y-1.5 text-muted-foreground">
      <div className="flex items-center gap-2 text-xs">
        <ProviderIcon provider={turn.providerId} />
        <span className="font-medium">{turn.provider}</span>
        {turn.model && <span className="truncate">{displayChatModel(turn.providerId, turn.model)}</span>}
        {seconds > 0 && (
          <span aria-hidden="true" className="tabular-nums">
            · {seconds}s
          </span>
        )}
      </div>
      <AgentWorking kind={kind}>{label}</AgentWorking>
    </div>
  )
}

export function ChatLiveTurn({ savedPromptIds }: { savedPromptIds?: string[] }) {
  const turn = useChatLiveTurn()?.turn
  if (!turn || (turn.savedPromptId && savedPromptIds?.includes(turn.savedPromptId))) return null
  return (
    <div className="space-y-5" data-chat-live-turn="">
      <UserMessage text={turn.prompt} />
      <div className="space-y-2">
        {turn.completed && <ChatActivityLog stages={turn.completed} />}
        {turn.status && turn.status !== 'interrupted' ? (
          <ChatActivityRow key={turn.startedAt} turn={turn} stage={turn.status} />
        ) : (
          <p className="text-xs text-muted-foreground empty:sr-only" role="status">
            {turn.status === 'interrupted'
              ? 'Reply interrupted. Delivery could not be confirmed.'
              : turn.text &&
                (turn.source === 'appraise' ? (
                  'Appraise'
                ) : (
                  <ProviderLabel provider={turn.providerId} model={turn.model} />
                ))}
          </p>
        )}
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
