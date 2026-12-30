'use client'

import { useState, type ReactNode } from 'react'
import { ArrowLeft, Code, MessageSquare, Save } from 'lucide-react'
import Link from 'next/link'

import { UnsavedChangesGuard } from '@/components/form/unsaved-changes-guard'
import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import type { ActionChatEntry } from '@/lib/step-definition/action-chat'
import type { ActionEditor } from '@/types/action-editor'
import { ActionChatPanel } from './action-chat-panel'
import { ActionCodePanel, OpenInEditorButtons } from './action-code-panel'
import { ActionDetailsPanel } from './action-details-panel'
import { ActionPublishDialog } from './action-publish-dialog'
import { PublishedStepSuccess } from './action-published'
import { ActionSentence } from './action-sentence'
import { ActionTryPanel, type ActionTryEnvironment } from './action-try-panel'
import { useActionChat, type ActionAgentSetup, type ActionChat } from './use-action-chat'
import { useActionDraft, type ActionDraft, type ActionDraftOptions } from './use-action-draft'

export type { StepDefinitionEditorDraft } from './use-action-draft'

function savedLabel({ dirty, isNew, savedDraft }: ActionDraft) {
  if (savedDraft && !dirty) return 'Draft, saved'
  return isNew ? 'New' : 'Not saved'
}

type Mode = 'chat' | 'code'
const modes = [
  { label: 'Chat', value: 'chat', Icon: MessageSquare },
  { label: 'Code', value: 'code', Icon: Code },
] as const

function ModeSwitch({ mode, onChange }: { mode: Mode; onChange: (mode: Mode) => void }) {
  return (
    <div
      role="group"
      aria-label="How to make it"
      className="mx-auto grid shrink-0 grid-cols-2 rounded-full border border-border bg-muted/60 p-1"
    >
      {modes.map(({ Icon, label, value }) => (
        <button
          key={value}
          type="button"
          aria-pressed={mode === value}
          className="app-focus flex min-h-8 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm [&[aria-pressed=true]_svg]:text-primary"
          onClick={() => onChange(value)}
        >
          <Icon aria-hidden="true" className="size-4" />
          {label}
        </button>
      ))}
    </div>
  )
}

function NameField({ draft, focusName }: { draft: ActionDraft; focusName: boolean }) {
  return (
    <>
      <Input
        aria-label="Action name"
        autoFocus={focusName}
        className="min-w-0 max-w-xs font-semibold"
        disabled={Boolean(draft.work)}
        maxLength={200}
        placeholder="Name this action"
        value={draft.definition.intent.title}
        onChange={event => {
          const title = event.target.value
          draft.change(current => ({ ...current, intent: { ...current.intent, title } }))
        }}
      />
      <span className="shrink-0 rounded-md bg-secondary px-2 py-1 text-xs text-muted-foreground">
        {savedLabel(draft)}
      </span>
    </>
  )
}

function HeaderButtons({ canSave, draft, onReview }: { canSave: boolean; draft: ActionDraft; onReview: () => void }) {
  return (
    <>
      <span role="status" className="mr-1 text-sm text-muted-foreground">
        {draft.status}
      </span>
      {canSave && (
        <Button
          type="button"
          variant="secondary"
          disabled={Boolean(draft.work) || !draft.canSave || !draft.dirty}
          onClick={() => void draft.save()}
        >
          <Save aria-hidden="true" /> Save draft
        </Button>
      )}
      <Button type="button" disabled={!draft.canPublish} onClick={onReview}>
        Review and publish
      </Button>
    </>
  )
}

function Header({
  draft,
  focusName,
  mode,
  onMode,
  onReview,
}: {
  draft: ActionDraft
  focusName: boolean
  mode: Mode
  /** Missing when there is no chat to switch to. */
  onMode?: (mode: Mode) => void
  onReview: () => void
}) {
  // An empty chat has nothing to name, save or publish yet.
  const started = mode === 'code' || !draft.isNew
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border pb-3">
      <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
        <Button size="sm" variant="ghost" nativeButton={false} render={<Link href="/actions" />}>
          <ArrowLeft aria-hidden="true" /> Actions
        </Button>
        {started && <NameField draft={draft} focusName={focusName} />}
      </div>
      {onMode && <ModeSwitch mode={mode} onChange={onMode} />}
      <div
        className={cn(
          'flex min-h-9 flex-1 flex-wrap items-center justify-end gap-2',
          // The same width as the left side keeps the switch in the middle. The code's buttons need more room.
          mode === 'chat' ? 'basis-72' : 'basis-auto',
        )}
      >
        {started && <HeaderButtons draft={draft} canSave={mode === 'code' || draft.dirty} onReview={onReview} />}
      </div>
    </header>
  )
}

/** The code, the sentence and "Try it". */
function CodeMode({
  draft,
  editors,
  environments,
  firstTab,
  onFix,
}: {
  draft: ActionDraft
  editors: ActionEditor[]
  environments: ActionTryEnvironment[]
  firstTab: 'code' | 'details'
  onFix?: () => void
}) {
  const [tab, setTab] = useState<string>(firstTab)
  const { definition } = draft
  return (
    <>
      {definition.human.signature.trim() ? (
        <ActionSentence
          className="text-base leading-8"
          signature={definition.human.signature}
          inputNames={definition.inputs.map(input => input.name)}
          keyword={definition.human.keywordCompatibility[0]}
        />
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setTab('details')}>
          Add the sentence tests will use
        </Button>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Parts of the action">
            <TabsTrigger value="code">Code</TabsTrigger>
            <TabsTrigger value="details">Sentence and inputs</TabsTrigger>
          </TabsList>
          {tab === 'code' && (
            <div className="flex flex-wrap gap-2">
              <OpenInEditorButtons draft={draft} editors={editors} />
            </div>
          )}
        </div>
        <TabsContent value="code" keepMounted>
          <ActionCodePanel draft={draft} />
        </TabsContent>
        <TabsContent value="details">
          <ActionDetailsPanel draft={draft} />
        </TabsContent>
      </Tabs>
      <ActionTryPanel draft={draft} environments={environments} onFix={onFix} />
    </>
  )
}

type EditorProps = ActionDraftOptions & {
  /** The code editors found on this computer. */
  editors?: ActionEditor[]
  /** The page's own heading. In Chat only screen readers get it. */
  heading?: { title: string; children: ReactNode }
}

function CodeOnlyEditor({ editors = [], heading, ...options }: EditorProps) {
  const draft = useActionDraft(options)
  return <Editor draft={draft} editors={editors} heading={heading} options={options} />
}

function ChatEditor({
  agent,
  editors = [],
  heading,
  initialChat = [],
  ...options
}: EditorProps & { agent: ActionAgentSetup; initialChat?: ActionChatEntry[] }) {
  const draft = useActionDraft(options)
  const chat = useActionChat(draft, agent, initialChat)
  return <Editor chat={{ agent, chat }} draft={draft} editors={editors} heading={heading} options={options} />
}

/** Fills the window, like the other chats. */
const chatPage =
  '-mx-4 -mb-6 flex h-[calc(100dvh-4rem)] min-w-0 flex-col sm:-mx-6 lg:-my-5 lg:h-dvh [&>header]:px-4 [&>header]:pt-3 sm:[&>header]:px-6'

/** New actions start in Chat. Work that wasn't made in this chat opens as code, the way it was left. */
function firstMode({ initialDraft, proposal }: ActionDraftOptions, chat?: ActionChat): Mode {
  if (!chat) return 'code'
  return chat.entries.length > 0 || !(initialDraft || proposal) ? 'chat' : 'code'
}

function useReview(draft: ActionDraft) {
  const [reviewing, setReviewing] = useState(false)
  const review = async () => {
    if (await draft.readyToReview()) setReviewing(true)
    else toast({ title: 'The code just changed', description: 'Read the new code and try it again first.' })
  }
  return { close: () => setReviewing(false), review, reviewing }
}

type OpenEditorProps = {
  chat?: { agent: ActionAgentSetup; chat: ActionChat }
  draft: ActionDraft
  editors: ActionEditor[]
  heading: EditorProps['heading']
  options: ActionDraftOptions
}

function Editor(props: OpenEditorProps) {
  const { published } = props.draft
  return published ? <PublishedStepSuccess published={published} /> : <OpenEditor {...props} />
}

function OpenEditor({ chat: talk, draft, editors, heading, options }: OpenEditorProps) {
  const fromChat = Boolean(options.proposal)
  const [mode, setMode] = useState(() => firstMode(options, talk?.chat))
  const { close, review, reviewing } = useReview(draft)
  const { environments = [] } = options

  const chatting = mode === 'chat'
  return (
    <div className={chatting ? chatPage : 'space-y-4'}>
      <UnsavedChangesGuard unsaved={draft.dirty} subject="action" />
      {heading && <PageHeading heading={heading} hidden={chatting} />}
      <Header
        draft={draft}
        focusName={fromChat && !draft.savedDraft}
        mode={mode}
        onMode={talk && setMode}
        onReview={() => void review()}
      />
      {talk && chatting ? (
        <ActionChatPanel {...talk} draft={draft} environments={environments} onCode={() => setMode('code')} />
      ) : (
        <CodeMode
          draft={draft}
          editors={editors}
          environments={environments}
          firstTab={fromChat ? 'details' : 'code'}
          onFix={
            talk &&
            (() => {
              setMode('chat')
              void talk.chat.send('Fix the failing try')
            })
          }
        />
      )}
      <ActionPublishDialog draft={draft} open={reviewing} onClose={close} />
    </div>
  )
}

function PageHeading({ heading, hidden }: { heading: NonNullable<EditorProps['heading']>; hidden: boolean }) {
  if (hidden) return <h1 className="sr-only">{heading.title}</h1>
  return (
    <div>
      <PageHeader>{heading.title}</PageHeader>
      {heading.children}
    </div>
  )
}

/** Makes an action, by telling the agent about it in Chat or by writing its code. */
export function StepDefinitionDraftEditor({
  agent,
  initialChat,
  ...props
}: EditorProps & { agent?: ActionAgentSetup; initialChat?: ActionChatEntry[] }) {
  return agent ? <ChatEditor {...props} agent={agent} initialChat={initialChat} /> : <CodeOnlyEditor {...props} />
}
