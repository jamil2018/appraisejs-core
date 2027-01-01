import { ArrowLeft, Braces, Check, X } from 'lucide-react'

import Image from 'next/image'
import Link from 'next/link'
import { withProjectScope } from '@/lib/project-scope'
import { AgentWorking } from '@/components/agent-activity/agent-activity'
import { Button } from '@/components/ui/button'
import type { ActionChatEntry, ActionChatStep } from '@/lib/step-definition/action-chat'
import { ChatReplyMarkdown } from '../conversations/chat-reply-markdown'
import { userMessageClass } from '../conversations/conversation-message-styles'
import { ConversationViewport } from '../conversations/conversation-viewport'
import { ActionChatComposer } from './action-chat-composer'
import type { ActionTryEnvironment } from './action-try-panel'
import type { ActionAgentSetup, ActionChat } from './use-action-chat'
import type { ActionDraft } from './use-action-draft'

function WorkSteps({ steps }: { steps: ActionChatStep[] }) {
  return (
    <ul aria-label="What the agent did" className="space-y-1.5 text-sm">
      {steps.map(({ ok, text }, index) => (
        <li key={index} className={ok ? 'flex gap-2.5' : 'flex gap-2.5 text-danger'}>
          {ok ? (
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />
          ) : (
            <X aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          )}
          <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
        </li>
      ))}
    </ul>
  )
}

/** The buttons under the agent's last message. */
function Answers({
  chat,
  draft,
  entry,
  place,
}: {
  chat: ActionChat
  draft: ActionDraft
  entry: Extract<ActionChatEntry, { who: 'agent' }>
  place?: ActionTryEnvironment
}) {
  const waiting = Boolean(draft.work)
  if (entry.asksToChange)
    return (
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={waiting} onClick={() => void chat.send('Go ahead', true)}>
          Let it change {place?.name}
        </Button>
        <Button nativeButton={false} render={<a href="#action-tests" />} size="sm" variant="outline">
          I’ll try it myself
        </Button>
      </div>
    )
  if (!entry.choices?.length) return null
  return (
    <div role="group" aria-label="Suggested answers" className="flex flex-wrap gap-2">
      {entry.choices.map(choice => (
        <Button
          key={choice}
          type="button"
          size="sm"
          variant="outline"
          className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
          disabled={waiting}
          onClick={() => void chat.send(choice)}
        >
          {choice}
        </Button>
      ))}
    </div>
  )
}

function Message({ entry }: { entry: ActionChatEntry }) {
  if (entry.who === 'you') return <p className={userMessageClass}>{entry.text}</p>
  return entry.who === 'work' ? <WorkSteps steps={entry.steps} /> : <ChatReplyMarkdown text={entry.text} />
}

export function ActionChatPanel({
  agent,
  chat,
  draft,
  environments,
  onStartBlank,
}: {
  agent: ActionAgentSetup
  chat: ActionChat
  draft: ActionDraft
  environments: ActionTryEnvironment[]
  onStartBlank?: () => void
}) {
  const { busy, entries } = chat
  const place = environments.find(item => item.id === draft.target.environmentId)
  const starting = Boolean(onStartBlank)
  const composer = (
    <ActionChatComposer
      agent={agent}
      chat={chat}
      draft={draft}
      environments={environments}
      starting={starting}
      hint={entries.length ? 'Message the assistant' : 'Describe what you want the action to do'}
    />
  )
  const thread = (
    <ConversationViewport
      embedded={!starting}
      label="Chat messages"
      header={
        starting && entries.length > 0 ? <h1 className="text-base font-medium leading-6">Create action</h1> : null
      }
      emptyContent={
        starting && !entries.length ? (
          <header className="flex flex-col items-center gap-2 text-center">
            <div className="relative grid h-12 w-[4.25rem] place-items-center">
              <Image
                src="/logo.svg"
                alt=""
                width={68}
                height={68}
                className="absolute [.light_&]:content-[url(/logo-light.svg)]"
              />
            </div>
            <h1 className="text-2xl">What should your action do?</h1>
          </header>
        ) : undefined
      }
      composer={
        onStartBlank ? (
          <div className="space-y-1.5">
            {composer}
            {!busy && (
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1 px-1 text-xs text-muted-foreground">
                <Link
                  href={withProjectScope('/actions', agent.projectId)}
                  className="app-focus flex min-h-8 items-center gap-1.5 rounded-lg px-2 hover:bg-muted hover:text-foreground"
                >
                  <ArrowLeft aria-hidden="true" className="size-3.5" /> Actions
                </Link>
                <button
                  type="button"
                  className="app-focus flex min-h-8 items-center gap-1.5 rounded-lg px-2 hover:bg-muted hover:text-foreground"
                  onClick={onStartBlank}
                >
                  <Braces aria-hidden="true" className="size-3.5" /> Start with a blank function
                </button>
              </div>
            )}
          </div>
        ) : null
      }
      savedPromptIds={entries.flatMap((entry, index) => (entry.who === 'you' ? [String(index)] : []))}
    >
      <div role="log" className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
        {entries.map((entry, index) => (
          <Message key={index} entry={entry} />
        ))}
      </div>
      <ConversationProgress chat={chat} draft={draft} place={place} />
    </ConversationViewport>
  )
  if (starting) return thread
  return (
    <section aria-label="AI assistance" className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
      <h2 className="px-4 pt-4 font-semibold tracking-tight">{entries.length ? 'Refine with AI' : 'Build with AI'}</h2>
      {entries.length ? (
        <div className="mt-3 flex h-[clamp(13rem,34dvh,26rem)] min-w-0 border-y border-border bg-background/60">
          {thread}
        </div>
      ) : null}
      <div className="min-w-0 p-4">
        {composer}
        {!busy && draft.checks.tries.length > 0 && (
          <a className="app-focus mt-3 block text-sm font-medium text-selection hover:underline" href="#action-tests">
            View test results ({draft.checks.tries.filter(item => item.passed).length}/{draft.checks.tries.length}{' '}
            passed)
          </a>
        )}
      </div>
    </section>
  )
}

function ConversationProgress({
  chat,
  draft,
  place,
}: {
  chat: ActionChat
  draft: ActionDraft
  place?: ActionTryEnvironment
}) {
  const { busy, doing, entries } = chat
  const last = entries.at(-1)

  return (
    <>
      {busy && <AgentWorking kind={doing?.startsWith('Trying') ? 'run' : 'write'}>{doing ?? 'Sending…'}</AgentWorking>}
      {!busy && last?.who === 'agent' && <Answers chat={chat} draft={draft} entry={last} place={place} />}
    </>
  )
}
