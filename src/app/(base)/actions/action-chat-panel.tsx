import { Check, X } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'

import { AgentWorking } from '@/components/agent-activity/agent-activity'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import type { ActionChatEntry, ActionChatStep } from '@/lib/step-definition/action-chat'
import type { ActionTry } from '@/types/action-try'
import { ChatReplyMarkdown } from '../conversations/chat-reply-markdown'
import { userMessageClass } from '../conversations/conversation-message-styles'
import { ConversationViewport } from '../conversations/conversation-viewport'
import { ActionChatComposer } from './action-chat-composer'
import { ActionSentence } from './action-sentence'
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
  onCode,
  place,
}: {
  chat: ActionChat
  draft: ActionDraft
  entry: Extract<ActionChatEntry, { who: 'agent' }>
  onCode: () => void
  place?: ActionTryEnvironment
}) {
  const waiting = Boolean(draft.work)
  if (entry.asksToChange)
    return (
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={waiting} onClick={() => void chat.send('Go ahead', true)}>
          Let it change {place?.name}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={waiting} onClick={onCode}>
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

function resultBadge({ checks }: ActionDraft) {
  if (checks.passed) return <StatusBadge tone="success" label="Ready to publish" />
  if (checks.tries.length || checks.diagnostics.length) return <StatusBadge tone="danger" label="The last try failed" />
  return <StatusBadge label="Not tried" />
}

/** The values in the order the sentence names them. Saved values are in alphabetical order. */
const inputText = (names: string[], inputs: Record<string, unknown>) =>
  names
    .filter(name => name in inputs)
    .map(name => `${name}: ${typeof inputs[name] === 'string' ? inputs[name] : JSON.stringify(inputs[name])}`)
    .join(', ')

function ExampleResult({ result, values }: { result?: ActionTry; values: string }) {
  return (
    <li className="min-w-0 [overflow-wrap:anywhere]">
      <span className="font-medium">{values || 'No values needed'}</span>
      {result && (
        <span className={result.passed ? 'block text-success' : 'block text-danger'}>
          {result.passed ? `Passed in ${(result.durationMs / 1000).toFixed(1)} s` : 'Failed'}
        </span>
      )}
    </li>
  )
}

/** The action as it stands, under the chat. */
function ResultCard({ draft, onCode }: { draft: ActionDraft; onCode: () => void }) {
  const { checks, definition } = draft
  const names = definition.inputs.map(input => input.name)
  const pictured =
    checks.tries.find(item => item.screenshot && !item.passed) ?? checks.tries.find(item => item.screenshot)
  return (
    <section aria-label="The action" className="space-y-3.5 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="min-w-0 text-[15px] font-semibold [overflow-wrap:anywhere]">{definition.intent.title}</h2>
        {resultBadge(draft)}
      </div>
      <ActionSentence
        signature={definition.human.signature}
        inputNames={names}
        keyword={definition.human.keywordCompatibility[0]}
      />
      <div className="flex flex-wrap gap-4 text-sm">
        <ul aria-label="Examples" className="min-w-0 flex-1 basis-60 space-y-2">
          {definition.agent.examples.map(({ inputs }, index) => (
            <ExampleResult key={index} values={inputText(names, inputs)} result={checks.tries[index]} />
          ))}
        </ul>
        {pictured && (
          <Image
            unoptimized
            alt={`The page after ${pictured.name}`}
            className="h-auto min-w-0 flex-1 basis-72 self-start rounded-lg border border-border"
            height={720}
            src={pictured.screenshot!}
            width={1280}
          />
        )}
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onCode}>
        Read the code
      </Button>
    </section>
  )
}

function Hero({ children }: { children: string }) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className="relative grid h-12 w-[4.25rem] place-items-center">
        <Image
          src="/logo.svg"
          alt=""
          width={68}
          height={68}
          className="absolute [.light_&]:content-[url(/logo-light.svg)]"
        />
      </div>
      <h2 className="text-2xl">{children}</h2>
    </div>
  )
}

/** What stands in for the composer when the agent can't work on this action. */
function blockedReason(draft: ActionDraft, environments: ActionTryEnvironment[]) {
  if (!draft.ownCode)
    return 'This action has no code of its own, because it reuses something that already exists. Change it in Code.'
  if (environments.length) return null
  return (
    <>
      The agent tries the action on a real page, so it needs an environment first.{' '}
      <Link className="font-medium text-foreground underline" href="/settings/environments">
        Add an environment
      </Link>
    </>
  )
}

export function ActionChatPanel({
  agent,
  chat,
  draft,
  environments,
  onCode,
}: {
  agent: ActionAgentSetup
  chat: ActionChat
  draft: ActionDraft
  environments: ActionTryEnvironment[]
  onCode: () => void
}) {
  const { busy, doing, entries } = chat
  const last = entries.at(-1)
  const place = environments.find(item => item.id === draft.target.environmentId)
  const blocked = blockedReason(draft, environments)
  const composer = blocked ? (
    <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{blocked}</p>
  ) : (
    <ActionChatComposer
      agent={agent}
      chat={chat}
      draft={draft}
      environments={environments}
      hint={draft.isNew ? 'Describe what it should do or check' : 'Ask for a change'}
    />
  )
  return (
    <ConversationViewport
      embedded
      label="Chat with the agent"
      header={null}
      composer={composer}
      emptyContent={
        entries.length ? undefined : (
          <Hero>{draft.isNew ? 'What should this action do?' : 'What should I change?'}</Hero>
        )
      }
      savedPromptIds={entries.flatMap((entry, index) => (entry.who === 'you' ? [String(index)] : []))}
    >
      <div role="log" className="space-y-5">
        {entries.map((entry, index) => (
          <Message key={index} entry={entry} />
        ))}
      </div>
      {busy && <AgentWorking kind={doing?.startsWith('Trying') ? 'run' : 'write'}>{doing ?? 'Sending…'}</AgentWorking>}
      {!busy && last?.who === 'agent' && (
        <Answers chat={chat} draft={draft} entry={last} onCode={onCode} place={place} />
      )}
      {!busy && draft.savedDraft && draft.ownCode && <ResultCard draft={draft} onCode={onCode} />}
    </ConversationViewport>
  )
}
