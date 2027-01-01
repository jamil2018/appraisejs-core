'use client'

import { useId, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ChevronDown, CodeXml, Pencil, Save, SquareFunction } from 'lucide-react'
import Link from 'next/link'

import { UnsavedChangesGuard } from '@/components/form/unsaved-changes-guard'
import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import { withProjectScope } from '@/lib/project-scope'
import { toast } from '@/hooks/use-toast'
import type { ActionChatEntry } from '@/lib/step-definition/action-chat'
import type { ActionEditor } from '@/types/action-editor'
import { ActionChatPanel } from './action-chat-panel'
import { ActionCodePanel, OpenInEditorButtons } from './action-code-panel'
import { ActionDetailsPanel } from './action-details-panel'
import { ActionPublishDialog } from './action-publish-dialog'
import { PublishedStepSuccess } from './action-published'
import { draftSignature, exampleUsage, functionSignature } from './action-function-display'
import { ActionSnippet } from './action-snippet'
import { ActionTryPanel } from './action-try-panel'
import { useActionChat, type ActionAgentSetup, type ActionChat } from './use-action-chat'
import { useActionDraft, type ActionDraft, type ActionDraftOptions } from './use-action-draft'

export type { StepDefinitionEditorDraft } from './use-action-draft'

function savedLabel({ dirty, isNew, savedDraft }: ActionDraft) {
  if (savedDraft && !dirty) return 'Draft, saved'
  return isNew ? 'New' : 'Not saved'
}

function Header({ draft, projectId, onReview }: { draft: ActionDraft; projectId?: string; onReview: () => void }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          nativeButton={false}
          render={<Link href={projectId ? withProjectScope('/actions', projectId) : '/actions'} />}
        >
          <ArrowLeft aria-hidden="true" /> Actions
        </Button>
        <span className="rounded-md bg-secondary px-2 py-1 text-xs text-muted-foreground">{savedLabel(draft)}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span role="status" className="mr-1 text-xs text-muted-foreground max-sm:basis-full">
          {draft.status}
        </span>
        <Button
          type="button"
          variant="secondary"
          disabled={Boolean(draft.work) || !draft.canSave || !draft.dirty}
          onClick={() => void draft.save()}
        >
          <Save aria-hidden="true" /> Save draft
        </Button>
        <Button type="button" disabled={!draft.canPublish} onClick={onReview}>
          Review and publish
        </Button>
      </div>
    </header>
  )
}

function FunctionPreview({ draft }: { draft: ActionDraft }) {
  const { definition, problem } = draft
  const preview = {
    title: definition.intent.title.trim() || 'functionName',
    reference: definition.identity,
    inputs: definition.inputs,
    outputs: definition.outputs,
  }
  return (
    <section aria-label="Function preview" className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
      <div className="flex items-center gap-2.5 px-4 pt-4">
        <span className="grid size-9 place-items-center rounded-xl bg-violet-400/10 text-violet-300 ring-1 ring-inset ring-violet-400/20 [.light_&]:text-violet-700">
          <SquareFunction aria-hidden="true" className="size-5" />
        </span>
        <h2 className="font-semibold tracking-tight">Function preview</h2>
      </div>
      <div className="space-y-2 p-4">
        <h3 className="text-xs font-medium text-muted-foreground">Signature</h3>
        <code className="block whitespace-pre-wrap text-[13px] leading-5 text-selection [overflow-wrap:anywhere]">
          {problem ? 'Check the definition' : functionSignature(preview)}
        </code>
      </div>
      <div className="space-y-2 border-t border-border bg-background/60 p-4">
        <h3 className="text-xs font-medium text-muted-foreground">Example</h3>
        <pre className="whitespace-pre-wrap text-[13px] leading-5 [overflow-wrap:anywhere]">
          {problem ? 'Finish the definition to see an example.' : <ActionSnippet code={exampleUsage(preview, true)} />}
        </pre>
      </div>
    </section>
  )
}

function ActionReview({ draft }: { draft: ActionDraft }) {
  const [editing, setEditing] = useState(false)
  const { definition } = draft
  const { intent } = definition
  return (
    <section aria-label="Action review" className="min-w-0 rounded-2xl border border-border bg-card">
      <div className="flex flex-wrap items-center gap-3 p-4 sm:p-5">
        <span className="grid size-10 place-items-center rounded-xl bg-info/10 text-info ring-1 ring-inset ring-info/20">
          <SquareFunction aria-hidden="true" className="size-5" />
        </span>
        <h2 className="min-w-0 flex-1 basis-40 break-words text-lg font-semibold tracking-tight">
          {intent.title || 'Untitled action'}
        </h2>
        <Button type="button" size="sm" variant="outline" onClick={() => setEditing(!editing)} aria-expanded={editing}>
          {editing ? (
            'Done editing'
          ) : (
            <>
              <Pencil aria-hidden="true" /> Edit definition
            </>
          )}
        </Button>
      </div>
      {editing ? (
        <ActionDetailsPanel draft={draft} focusName={false} />
      ) : (
        <div className="min-w-0 space-y-4 px-4 pb-4 sm:px-5 sm:pb-5">
          {intent.description && (
            <p className="whitespace-pre-wrap text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
              {intent.description}
            </p>
          )}
          <pre className="whitespace-pre-wrap rounded-xl border border-border bg-background/70 p-3 text-[13px] leading-6 [overflow-wrap:anywhere]">
            <ActionSnippet code={draftSignature(definition)} />
          </pre>
          <ReviewStatus draft={draft} />
          {draft.problem && (
            <p role="alert" className="text-sm text-danger">
              {draft.problem}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

function Implementation({ draft, editors }: { draft: ActionDraft; editors: ActionEditor[] }) {
  const id = useId()
  const [open, setOpen] = useState(Boolean(draft.editor))
  // Mount Monaco on first use and keep its undo history when the section closes.
  const [loaded, setLoaded] = useState(open)
  const issue = draft.checks.diagnostics[0]
  const summary = draft.editor
    ? 'Open in ' + draft.editor.name
    : draft.ownCode
      ? 'View or edit TypeScript'
      : 'Reuses an existing action'
  return (
    <section className="min-w-0 rounded-2xl border border-border bg-card">
      <h2>
        <button
          type="button"
          className="app-focus group flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 rounded-2xl p-4 text-left hover:bg-accent/40"
          aria-expanded={open}
          aria-controls={id}
          aria-label="Implementation"
          onClick={() => {
            setLoaded(true)
            setOpen(!open)
          }}
        >
          <span className="grid size-9 place-items-center rounded-xl bg-info/10 text-info ring-1 ring-inset ring-info/20">
            <CodeXml aria-hidden="true" className="size-5" />
          </span>
          <span className="font-semibold">Implementation</span>
          <span className="ml-auto text-xs text-muted-foreground max-sm:hidden">{summary}</span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 text-muted-foreground transition-transform group-aria-expanded:rotate-180 max-sm:ml-auto"
          />
        </button>
      </h2>
      {!open && issue && (
        <p role="alert" className="break-words px-4 pb-4 text-sm text-danger">
          {issue}
        </p>
      )}
      <div id={id} hidden={!open} className="space-y-3 border-t border-border p-4">
        {loaded && (
          <>
            {draft.ownCode && editors.length > 0 && (
              <div className="flex flex-wrap gap-2 empty:hidden">
                <OpenInEditorButtons draft={draft} editors={editors} />
              </div>
            )}
            <ActionCodePanel draft={draft} />
          </>
        )}
      </div>
    </section>
  )
}

type EditorProps = ActionDraftOptions & {
  /** The code editors found on this computer. */
  editors?: ActionEditor[]
  heading?: { title: string; children: ReactNode }
}

function UnassistedEditor({ editors = [], heading, ...options }: EditorProps) {
  const draft = useActionDraft(options)
  return <Editor draft={draft} editors={editors} heading={heading} options={options} />
}

function AssistedEditor({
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

function editorMode(
  draft: ActionDraft,
  talk: OpenEditorProps['chat'],
  options: ActionDraftOptions,
  startedBlank: boolean,
) {
  const help = draft.ownCode && draft.playwright ? talk : undefined
  const generated = Boolean(help?.chat.hasResult)
  const welcome = !options.initialDraft && !options.proposal && !startedBlank && !generated
  return { help, generated, welcome }
}
function OpenEditor({ chat: talk, draft, editors, heading, options }: OpenEditorProps) {
  const { close, review, reviewing } = useReview(draft)
  const { environments = [] } = options
  const assistant = useRef<HTMLDivElement>(null)
  const [startedBlank, setStartedBlank] = useState(false)
  const { help, generated, welcome } = editorMode(draft, talk, options, startedBlank)
  if (help && welcome) {
    return (
      <ActionChatPanel {...help} draft={draft} environments={environments} onStartBlank={() => setStartedBlank(true)} />
    )
  }
  const askForFix =
    help &&
    (() => {
      assistant.current?.scrollIntoView?.({ block: 'nearest' })
      if (help.agent.setupNeeded) help.chat.setPrompt(current => current || 'Fix the failing try')
      else void help.chat.send('Fix the failing try')
    })
  return (
    <div className="min-w-0 space-y-4 [container-type:inline-size]">
      <UnsavedChangesGuard unsaved={draft.dirty} subject="action" />
      <EditorTitle generated={generated} heading={heading} />
      <Header draft={draft} projectId={options.projectId} onReview={() => void review()} />
      <div className="grid min-w-0 items-start gap-4 [@container(min-width:53rem)]:grid-cols-[minmax(0,1fr)_minmax(21rem,35%)]">
        <div className="grid min-w-0 gap-4">
          {generated ? (
            <ActionReview key={draft.adoptedRevision} draft={draft} />
          ) : (
            <section aria-label="Function definition" className="min-w-0 rounded-2xl border border-border bg-card">
              <ActionDetailsPanel draft={draft} focusName={Boolean(options.proposal && !draft.savedDraft)} />
            </section>
          )}
          <Implementation draft={draft} editors={editors} />
          <ActionTryPanel review={generated} draft={draft} environments={environments} onFix={askForFix} />
        </div>
        <div className="contents min-w-0 gap-4 [@container(min-width:53rem)]:sticky [@container(min-width:53rem)]:top-4 [@container(min-width:53rem)]:grid">
          {help ? (
            <div ref={assistant} id="action-chat" className={generated ? 'min-w-0' : 'row-start-1 min-w-0'}>
              <ActionChatPanel {...help} draft={draft} environments={environments} />
            </div>
          ) : (
            <ManualHelp draft={draft} options={options} />
          )}
          {!generated && <FunctionPreview draft={draft} />}
        </div>
      </div>
      <ActionPublishDialog draft={draft} open={reviewing} onClose={close} />
    </div>
  )
}

export function StepDefinitionDraftEditor({
  agent,
  initialChat,
  ...props
}: EditorProps & { agent?: ActionAgentSetup; initialChat?: ActionChatEntry[] }) {
  return agent ? <AssistedEditor {...props} agent={agent} initialChat={initialChat} /> : <UnassistedEditor {...props} />
}

function ReviewStatus({ draft }: { draft: ActionDraft }) {
  const {
    checks,
    definition: { execution },
  } = draft
  const passed = checks.tries.filter(item => item.passed).length

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {execution.kind === 'reviewed-extension' && (
          <StatusBadge
            label={
              execution.runtime === 'node'
                ? 'Node.js'
                : execution.runtime === 'browser'
                  ? 'Playwright'
                  : execution.runtime
            }
          />
        )}
        {checks.tries.length > 0 ? (
          <StatusBadge
            tone={checks.passed ? 'success' : 'danger'}
            label={passed + ' of ' + checks.tries.length + ' passed'}
          />
        ) : checks.passed ? (
          <StatusBadge tone="success" label="Last run passed" />
        ) : (
          <StatusBadge
            tone={checks.diagnostics.length ? 'danger' : 'neutral'}
            label={checks.diagnostics.length ? 'Check implementation' : 'Needs a test run'}
          />
        )}
        <a
          href="#action-chat"
          className="app-focus ml-auto text-sm font-medium text-selection hover:underline [@container(min-width:53rem)]:hidden"
        >
          Ask for changes
        </a>
      </div>
    </>
  )
}

function EditorTitle({ generated, heading }: { generated: boolean; heading: OpenEditorProps['heading'] }) {
  return (
    <>
      {generated ? (
        <PageHeader>Review action</PageHeader>
      ) : (
        heading && (
          <div>
            <PageHeader>{heading.title}</PageHeader>
            {heading.children}
          </div>
        )
      )}
    </>
  )
}

function ManualHelp({ draft, options }: { draft: ActionDraft; options: ActionDraftOptions }) {
  return (
    <>
      {draft.ownCode && (
        <p className="text-xs leading-5 text-muted-foreground">
          {!draft.playwright
            ? 'AI assistance is available for Playwright projects. Open Implementation to write Selenium code.'
            : options.reviewMode
              ? 'AI providers are disabled in this review build. Open Implementation to write code.'
              : 'Open a Playwright project to use AI assistance.'}
        </p>
      )}
    </>
  )
}
