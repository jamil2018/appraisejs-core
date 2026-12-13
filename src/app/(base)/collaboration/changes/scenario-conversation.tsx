'use client'

import Link from 'next/link'
import { MessageSquare, PanelRightClose, X } from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import {
  draftReferenceKey,
  exactScenarioReference,
  firstReferenceKey,
  parseScenarioThread,
  referenceLabel,
  safeFeedback,
  saveReviewQueue,
  scenarioThreadKey,
  type ScenarioNote,
  type ScenarioReference,
  type ScenarioThread,
} from '@/lib/repository-collaboration/scenario-thread'

import { LocalScenarioProposal } from './scenario-local-proposal'

type Controls = {
  active?: ScenarioReference
  open: (source?: ScenarioReference) => void
  addFromCode: (source: ScenarioReference, text: string) => string
}

const Context = createContext<Controls | null>(null)

export function useScenarioControls() {
  const value = useContext(Context)
  if (!value) throw new Error('Scenario feedback must be opened inside its exact review.')
  return value
}

export function ScenarioFeedbackButton() {
  const { open } = useScenarioControls()
  return (
    <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={() => open()}>
      <MessageSquare aria-hidden="true" />
      Add scenario feedback
    </Button>
  )
}

const changedEvent = 'appraise:scenario-feedback-changed'
const unavailable = Symbol('unavailable')

function subscribe(listener: () => void) {
  window.addEventListener(changedEvent, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(changedEvent, listener)
    window.removeEventListener('storage', listener)
  }
}

function currentValue(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return unavailable
  }
}

function useThread(key: string) {
  const raw = useSyncExternalStore(
    subscribe,
    () => currentValue(key),
    () => null,
  )
  function update(change: (state: ScenarioThread) => ScenarioThread | null) {
    try {
      const latest = localStorage.getItem(key)
      const next = change(parseScenarioThread(latest))
      if (!next) return 'The draft changed or reached its size limit. Your notes are unchanged.'
      const bytes = JSON.stringify(next)
      parseScenarioThread(bytes)
      localStorage.setItem(key, bytes)
      window.dispatchEvent(new Event(changedEvent))
      return ''
    } catch {
      return 'This browser could not save the change. Your notes are unchanged.'
    }
  }
  try {
    return { state: raw === unavailable ? null : parseScenarioThread(raw), update }
  } catch {
    return { state: null, update }
  }
}

function appendNote(state: ScenarioThread, payload: ScenarioNote, key?: string) {
  if (state.queue.length >= 16) return null
  return { ...state, queue: [...state.queue, payload], draft: key ? { ...state.draft, [key]: '' } : state.draft }
}

const chipClass = 'app-focus inline-flex min-w-0 rounded-md border bg-muted px-2 py-1 text-xs [overflow-wrap:anywhere]'

function SourceChip({ source, href }: { source: ScenarioReference; href?: string }) {
  return href ? (
    <Link className={chipClass} href={href} prefetch={false}>
      {referenceLabel(source)}
    </Link>
  ) : (
    <span className={chipClass}>{referenceLabel(source)}</span>
  )
}

function SavedNotes({
  notes,
  link,
}: {
  notes: ScenarioNote[]
  link: (source: ScenarioReference) => string | undefined
}) {
  if (!notes.length) return null
  return (
    <ol aria-label="Saved local messages" className="space-y-2">
      {notes.map(note => (
        <li key={note.id} className="space-y-2 rounded-md bg-muted/60 p-2.5">
          <p className="text-xs font-medium text-muted-foreground">You · Saved locally</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
          {note.source && <SourceChip source={note.source} href={link(note.source)} />}
        </li>
      ))}
    </ol>
  )
}

function QueueNote({
  note,
  link,
  change,
}: {
  note: ScenarioNote
  link: (source: ScenarioReference) => string | undefined
  change: (next: ScenarioNote | undefined, expected: ScenarioNote) => string
}) {
  const [editing, setEditing] = useState<{ note: ScenarioNote; text: string }>()
  const [error, setError] = useState('')
  function update(next: ScenarioNote | undefined, expected: ScenarioNote) {
    const failure = change(next, expected)
    setError(failure)
    if (!failure) setEditing(undefined)
  }
  return (
    <li className="min-w-0 space-y-2 rounded-md border p-2">
      {note.source && <SourceChip source={note.source} href={link(note.source)} />}
      {editing ? (
        <QueueEditor
          value={editing.text}
          draft={text => setEditing(prev => (prev ? { ...prev, text } : prev))}
          cancel={() => setEditing(undefined)}
          save={() => update({ ...editing.note, text: editing.text.trim() }, editing.note)}
        />
      ) : (
        <>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
          <Button size="sm" variant="ghost" onClick={() => setEditing({ note, text: note.text })}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" onClick={() => update(undefined, note)}>
            Remove
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </li>
  )
}

function QueueEditor({
  value,
  draft,
  save,
  cancel,
}: {
  value: string
  draft: (text: string) => void
  save: () => void
  cancel: () => void
}) {
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="block">Edit queued note</span>
        <Textarea rows={2} maxLength={1000} value={value} onChange={event => draft(event.target.value)} />
      </label>
      <Button size="sm" variant="outline" disabled={!value.trim() || !safeFeedback(value)} onClick={save}>
        Save edit
      </Button>
      <Button size="sm" variant="ghost" onClick={cancel}>
        Cancel edit
      </Button>
    </div>
  )
}

function changeQueue(state: ScenarioThread, next: ScenarioNote | undefined, expected: ScenarioNote) {
  const current = state.queue.find(item => item.id === expected.id)
  if (!current || JSON.stringify(current) !== JSON.stringify(expected)) return null
  return { ...state, queue: state.queue.flatMap(item => (item.id !== expected.id ? [item] : next ? [next] : [])) }
}

type PanelProps = {
  thread: ReturnType<typeof useThread>
  active?: ScenarioReference
  link: (source: ScenarioReference) => string | undefined
  composer: RefObject<HTMLTextAreaElement | null>
  close: () => void
  clear: () => void
  preview: () => void
  append: (text: string, source?: ScenarioReference) => string
}

function ScenarioComposer({ thread, active, link, composer, clear, append }: PanelProps) {
  const [failure, setFailure] = useState('')
  const key = draftReferenceKey(active)
  const content = thread.state?.draft[key] ?? ''
  function store(text: string) {
    setFailure(
      safeFeedback(text)
        ? thread.update(state => ({ ...state, draft: { ...state.draft, [key]: text } }))
        : 'Remove sensitive or unsupported text before saving.',
    )
  }
  return (
    <>
      <label className="block space-y-1.5">
        <span className="font-medium">{active ? 'Line feedback' : 'Scenario feedback'}</span>
        <Textarea
          ref={composer}
          rows={3}
          maxLength={1000}
          value={content}
          onChange={event => store(event.target.value)}
          disabled={!thread.state}
          className="min-h-20 min-w-0 resize-y"
        />
      </label>
      {active && (
        <div className="flex min-w-0 items-center gap-1">
          <SourceChip source={active} href={link(active)} />
          <Button
            variant="ghost"
            size="icon"
            className="size-11 shrink-0 sm:size-8"
            aria-label="Remove line context"
            onClick={clear}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      {failure && <p role="alert">{failure}</p>}
      <Button
        variant="outline"
        size="sm"
        className="min-h-11 sm:min-h-8"
        disabled={!content.trim()}
        onClick={() => setFailure(append(content, active))}
      >
        Add note to review
      </Button>
    </>
  )
}

function PanelQueue({ thread, link, preview }: Pick<PanelProps, 'thread' | 'link' | 'preview'>) {
  const queue = thread.state?.queue
  if (!queue?.length) return null
  return (
    <>
      <p className="font-medium">Queued notes</p>
      <ol aria-label="Queued notes" className="space-y-2">
        {queue.map(note => (
          <QueueNote
            key={note.id}
            note={note}
            link={link}
            change={(next, expected) => thread.update(state => changeQueue(state, next, expected))}
          />
        ))}
      </ol>
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={preview}>
        Review queued notes
      </Button>
    </>
  )
}

function ConversationPanel(props: PanelProps) {
  const { thread, link, close, preview } = props
  return (
    <aside
      id="scenario-conversation-panel"
      aria-labelledby="scenario-conversation-heading"
      className="min-w-0 self-start rounded-lg border lg:sticky lg:top-3 lg:max-h-[calc(100dvh-1.5rem)] lg:overflow-y-auto"
    >
      <header className="flex items-center justify-between border-b px-3 py-1">
        <h4 id="scenario-conversation-heading" className="font-medium">
          Conversation
        </h4>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 sm:size-8"
          aria-label="Close conversation"
          onClick={close}
        >
          <PanelRightClose aria-hidden="true" />
        </Button>
      </header>
      <div className="min-w-0 space-y-3 p-3">
        <p className="text-muted-foreground">
          Notes stay in this browser. Agent delivery and replies are unavailable here.
        </p>
        <SavedNotes notes={thread.state?.saved ?? []} link={link} />
        <ScenarioComposer {...props} />
        {!thread.state && <p role="alert">The saved review is unavailable in this browser.</p>}
        <PanelQueue thread={thread} link={link} preview={preview} />
      </div>
    </aside>
  )
}

function BatchDialog({
  notes,
  scope,
  close,
  save,
  error,
}: {
  notes?: ScenarioNote[]
  scope: ConversationScopeProps['scope']
  close: () => void
  save: () => void
  error: string
}) {
  const saving = useRef(false)
  const [savePending, setSavePending] = useState(false)
  function onSavePendingChange(pending: boolean) {
    saving.current = pending
    setSavePending(pending)
  }
  const references = notes?.flatMap(({ source }) => (source ? [source] : []))
  const body = JSON.stringify({ scope, references })
  return (
    <Dialog
      open={Boolean(notes)}
      disablePointerDismissal={savePending}
      onOpenChange={(open, event) => {
        if (open) return
        if (saving.current) event.cancel()
        else close()
      }}
    >
      <DialogContent className="max-h-[80dvh] overflow-auto" closeDisabled={savePending}>
        <DialogTitle>Review queued notes</DialogTitle>
        <DialogDescription>Review a local preview or keep these notes in this browser.</DialogDescription>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          {notes?.map(note => (
            <li key={note.id} className="[overflow-wrap:anywhere]">
              <p className="font-medium">{note.source ? referenceLabel(note.source) : 'Scenario feedback'}</p>
              <p className="whitespace-pre-wrap">{note.text}</p>
            </li>
          ))}
        </ol>
        {notes && (
          <LocalScenarioProposal
            key={JSON.stringify([body, notes])}
            project={scope.projectId}
            body={body}
            notes={notes}
            onSavePendingChange={onSavePendingChange}
            notesOnly={
              <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-8" onClick={save}>
                Save notes only
              </Button>
            }
          />
        )}
        {error && <p role="alert">{error}</p>}
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={savePending}
            onClick={() => {
              if (!saving.current) close()
            }}
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RevisionPreview({ queue, impact }: { queue: ScenarioNote[]; impact?: { path: string; titles: string[] } }) {
  if (!queue.length) return null
  return (
    <details className="min-w-0 rounded-lg border p-3">
      <summary className="app-focus cursor-pointer font-medium">Preview revision request</summary>
      <div className="space-y-2 pt-2 [overflow-wrap:anywhere]">
        <p className="text-muted-foreground">Local draft only. This preview starts no agent work or code changes.</p>
        <ol className="list-decimal space-y-1 pl-5">
          {queue.map(note => (
            <li key={note.id}>
              {note.text}
              {note.source && (
                <span className="block text-xs text-muted-foreground">{referenceLabel(note.source)}</span>
              )}
            </li>
          ))}
        </ol>
        {impact && queue.some(note => note.source?.path === impact.path) && (
          <>
            <p className="font-medium">Shared impact in this export</p>
            <ul className="list-disc pl-5">
              {impact.titles.map((title, index) => (
                <li key={index}>{title}</li>
              ))}
            </ul>
            <p className="text-muted-foreground">Other exports may have additional consumers.</p>
          </>
        )}
      </div>
    </details>
  )
}

function narrow() {
  return !window.matchMedia('(min-width: 64rem)').matches
}

function useReviewPanel(initial?: ScenarioReference) {
  const [visible, setVisible] = useState(false)
  const [active, setActive] = useState(initial)
  const composer = useRef<HTMLTextAreaElement>(null)
  const focusNext = useRef(false)
  const scroll = useRef<number | null>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!visible || !focusNext.current) return
    focusNext.current = false
    composer.current?.focus({ preventScroll: !narrow() })
  }, [visible])
  function rememberFocus() {
    const current = document.activeElement
    previousFocus.current = current instanceof HTMLElement ? current : null
    scroll.current = narrow() ? window.scrollY : null
  }
  function show(focus = false) {
    if (visible) {
      if (focus) composer.current?.focus({ preventScroll: !narrow() })
      return
    }
    rememberFocus()
    focusNext.current = focus
    setVisible(true)
  }
  function close() {
    setVisible(false)
    requestAnimationFrame(() => {
      previousFocus.current?.focus({ preventScroll: true })
      if (scroll.current !== null && narrow()) window.scrollTo(0, scroll.current)
    })
  }
  function open(source?: ScenarioReference) {
    setActive(source)
    show(true)
  }
  return { visible, active, composer, open, show, close }
}

type ConversationScopeProps = {
  scope: Parameters<typeof scenarioThreadKey>[0]
  rawHref: string
  references: ScenarioReference[]
  initial?: ScenarioReference
  impact?: { path: string; titles: string[] }
  children: ReactNode
}

function useReviewSession({ scope, rawHref, references, initial }: ConversationScopeProps) {
  const thread = useThread(scenarioThreadKey(scope))
  const panel = useReviewPanel(initial)
  const [preview, setPreview] = useState<ScenarioNote[]>()
  const [failure, setFailure] = useState('')
  function verified(source: ScenarioReference) {
    return exactScenarioReference(source, references)
  }
  function link(source: ScenarioReference) {
    return verified(source) ? rawHref + '&source=' + encodeURIComponent(firstReferenceKey(source)) : undefined
  }
  function append(text: string, source?: ScenarioReference, consumeDraft = true) {
    if (source && !verified(source)) return 'This line does not match the reviewed snapshot.'
    const value = text.trim()
    if (!value || !safeFeedback(value)) return 'Enter feedback without sensitive text.'
    const note = { id: crypto.randomUUID(), text: value, source }
    return thread.update(state => appendNote(state, note, consumeDraft ? draftReferenceKey(source) : undefined))
  }
  function addFromCode(source: ScenarioReference, text: string) {
    const error = append(text, source, false)
    if (!error) panel.open(source)
    return error
  }
  function startPreview() {
    setFailure('')
    setPreview(thread.state?.queue)
  }
  function confirm() {
    if (!preview) return
    const error = preview.every(note => !note.source || verified(note.source))
      ? thread.update(state => saveReviewQueue(state, preview))
      : 'The saved reference no longer matches the scenario.'
    setFailure(error)
    if (!error) {
      setPreview(undefined)
      panel.show()
    }
  }
  return {
    thread,
    panel,
    link,
    append,
    addFromCode,
    startPreview,
    preview,
    failure,
    confirm,
    closePreview: () => setPreview(undefined),
  }
}

function QueueBar({ count, open }: { count: number; open: () => void }) {
  if (!count) return null
  return (
    <div
      role="region"
      aria-label="Review notes bar"
      className="relative z-10 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-lg border bg-popover px-2.5 py-1 shadow lg:sticky lg:bottom-2"
    >
      <span>
        {count} {count === 1 ? 'queued note' : 'queued notes'}
      </span>
      <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={open}>
        Review queued notes
      </Button>
    </div>
  )
}

function PanelTabs({ panel }: { panel: ReturnType<typeof useReviewPanel> }) {
  return (
    <div role="group" aria-label="Scenario panes" className="flex flex-wrap items-center gap-2">
      {panel.visible && (
        <Button size="sm" variant="ghost" className="min-h-11 lg:hidden" onClick={panel.close}>
          Changes
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        className="min-h-11 sm:min-h-8"
        aria-expanded={panel.visible}
        aria-controls={panel.visible ? 'scenario-conversation-panel' : undefined}
        onClick={() => (panel.visible ? panel.close() : panel.show())}
      >
        <MessageSquare aria-hidden="true" /> Conversation
      </Button>
    </div>
  )
}

export function ScenarioConversation(props: ConversationScopeProps) {
  const { children, impact } = props
  const { thread, panel, link, append, addFromCode, startPreview, preview, failure, confirm, closePreview } =
    useReviewSession(props)
  const queue = thread.state?.queue ?? []
  return (
    <Context.Provider value={{ active: panel.active, open: panel.open, addFromCode }}>
      <div data-scenario-conversation={panel.visible || undefined} className="min-w-0 space-y-2 text-sm">
        <PanelTabs panel={panel} />
        <div
          className={panel.visible ? 'grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(17rem,0.57fr)]' : 'min-w-0'}
        >
          <div className={panel.visible ? 'hidden min-w-0 lg:block' : 'min-w-0'}>
            {children}
            <div className="pt-2">
              <RevisionPreview queue={queue} impact={impact} />
            </div>
          </div>
          {panel.visible && (
            <ConversationPanel
              thread={thread}
              active={panel.active}
              link={link}
              composer={panel.composer}
              close={panel.close}
              clear={() => panel.open()}
              preview={startPreview}
              append={append}
            />
          )}
        </div>
        <QueueBar count={queue.length} open={startPreview} />
        <BatchDialog scope={props.scope} notes={preview} close={closePreview} save={confirm} error={failure} />
      </div>
    </Context.Provider>
  )
}
