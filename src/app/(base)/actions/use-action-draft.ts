'use client'

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { toast } from '@/hooks/use-toast'
import type { EditorPrefill, StepDraftOffer } from '@/services/conversation/editor-handoff'
import type { ActionEditor } from '@/types/action-editor'
import {
  closeOtherEditor,
  draftFingerprint,
  openDraftIn,
  publishDraft,
  readEditorChanges,
  saveCode,
  saveDefinition,
  tryDraft,
  type DraftRecord,
} from './action-draft-requests'
import type { ActionChatDraft, ActionChatRequest } from '@/lib/step-definition/action-chat'
import type { ActionChecks } from '@/types/action-try'
import { draftSignature, functionName } from './action-function-display'
import type { ActionTemplate } from './action-templates'
import type { ActionTryEnvironment, ActionTryTarget } from './action-try-panel'
import {
  applyManagedStepMetadata,
  createHumanStepDraft,
  draftHandlerBoilerplate,
  reconcileNamedInputs,
  functionProblem,
  withFunctionSignature,
  type DraftDefinition,
  restoreExpectations,
  type TrialExample,
} from '@/lib/step-definition/action-draft-definition'

export type StepDefinitionEditorDraft = {
  id: string
  revision: number
  definition: DraftDefinition
  artifact?: {
    automationFramework?: 'PLAYWRIGHT' | 'SELENIUM' | null
    examples?: TrialExample[]
    handlerSource?: string
    conformance?: { passed?: boolean } | null
  } | null
}
export type ActionDraftOptions = {
  projectId?: string
  reviewMode?: boolean
  automationFramework?: 'PLAYWRIGHT' | 'SELENIUM' | null
  /** Where an action that uses the page can be tried. */
  environments?: ActionTryEnvironment[]
  proposal?: { scope: StepDraftOffer; prefill: Extract<EditorPrefill, { kind: 'step-definition' }> }
  initialDraft?: StepDefinitionEditorDraft
  /** The editor the draft was left open in. */
  initialEditor?: ActionEditor | null
  /** Runs when a new action is saved for the first time. */
  onCreated?: (draftId: string) => void
}
type Saved = { draft: DraftRecord | null; fingerprint: string; hasCode: boolean }
type Work = 'saving' | 'trying' | 'opening' | 'publishing' | 'agent'

const EDITOR_CHECK_MS = 1_500
const untried: ActionChecks = { diagnostics: [], passed: false, tries: [] }

function startingDefinition({ initialDraft, proposal }: ActionDraftOptions) {
  if (initialDraft) return restoreExpectations(initialDraft.definition, initialDraft.artifact?.examples)
  const base = createHumanStepDraft()
  if (!proposal) return base
  const { title, description, signature } = proposal.prefill
  const name = functionName({ title, reference: base.identity })
  return withFunctionSignature(
    reconcileNamedInputs({ ...base, intent: { ...base.intent, title: name, description } }, signature),
  )
}

function startingTarget({ environments }: ActionDraftOptions): ActionTryTarget {
  return { environmentId: environments?.[0]?.id ?? '', path: '/' }
}

function starterCode(definition: DraftDefinition, options: ActionDraftOptions) {
  const engine = draftEngine(options)
  if (
    engine === 'SELENIUM' &&
    definition.execution.kind === 'reviewed-extension' &&
    definition.execution.runtime === 'browser'
  )
    return "import type { ActionHandler } from './contract.js'\nexport const handler: ActionHandler = async (input, { driver, resolveLocator }) => {\n  // Your code goes here.\n  throw new Error('Implement this Action before trying it.')\n}\n"
  return draftHandlerBoilerplate(definition)
}

function starting(options: ActionDraftOptions) {
  const definition = startingDefinition(options)
  const starter = starterCode(definition, options)
  const { initialDraft: draft, initialEditor: editor = null } = options
  const artifact = draft?.artifact
  const source = artifact?.handlerSource ?? starter
  const saved: Saved = {
    draft: draft ? { id: draft.id, revision: draft.revision, definition } : null,
    fingerprint: draftFingerprint(applyManagedStepMetadata(definition), source),
    hasCode: Boolean(artifact),
  }
  return {
    checks: { ...untried, passed: artifact?.conformance?.passed === true },
    definition,
    editor,
    saved,
    target: startingTarget(options),
    written: source === starter ? null : source,
  }
}

function hasBinding({ execution }: DraftDefinition, written: string | null) {
  if (execution.kind === 'unbound') return false
  if (execution.kind === 'reviewed-extension') return Boolean(written?.trim())
  if (execution.kind === 'operation' || execution.kind === 'native-operation')
    return Boolean(execution.handlerId.trim() && execution.handlerVersion.trim())
  return execution.steps.length > 0
}

function checkedStatus({ diagnostics, passed, tries }: ActionChecks) {
  if (passed) return 'Tried and passed'
  if (diagnostics.length) return /^Line \d+/.exec(diagnostics[0]!)?.[0].replace('Line', 'Fix line') ?? 'Fix the problem'
  return tries.length ? 'The last try failed' : 'Try it before you publish'
}

function workStatus(work: Work | null) {
  if (!work) return null
  return work === 'agent' ? 'The agent is working…' : 'Working…'
}

const unboundStatus = (ownCode: boolean) => (ownCode ? 'Add an implementation' : 'Choose what it runs')

const isUntouched = ({ human, intent, inputs, outputs }: DraftDefinition, written: string | null) =>
  written === null && !intent.title && !intent.description && !human.signature && !inputs.length && !outputs.length

/** What the draft still needs, and what to tell the person about it. */
function missingValues(definition: DraftDefinition, ownCode: boolean) {
  const needsExpected =
    ownCode &&
    definition.outputs.length > 0 &&
    definition.agent.examples.some(example =>
      definition.outputs.some(output => !Object.hasOwn(example.expected ?? {}, output.name)),
    )
  const missingInput =
    ownCode &&
    definition.agent.examples.some(example =>
      definition.inputs.some(input => input.required && !Object.hasOwn(example.inputs, input.name)),
    )
  return { needsExpected, missingInput }
}
function draftEngine(options: ActionDraftOptions) {
  return options.initialDraft?.artifact?.automationFramework ?? options.automationFramework
}
function runStatus(
  ownCode: boolean,
  bound: boolean,
  checks: ActionChecks,
  missingInput: boolean,
  needsExpected: boolean,
) {
  if (missingInput) return 'Enter parameter values'
  if (needsExpected) return 'Enter expected results'
  return bound ? checkedStatus(checks) : unboundStatus(ownCode)
}
function inspectDefinition(definition: DraftDefinition, selenium: boolean, invalid: boolean, originalTitle?: string) {
  const { execution, human, intent } = definition
  const ownCode = execution.kind === 'reviewed-extension'
  const usesPage = ownCode && execution.runtime === 'browser'
  const seleniumBrowser = selenium && usesPage
  const problem =
    seleniumBrowser && (definition.outputs.length || definition.inputs.some(input => input.type === 'json'))
      ? 'Selenium browser actions require a void return and do not accept JSON parameters. Choose Node.js or change the definition.'
      : functionProblem(definition, originalTitle)

  const missing = [
    { when: !intent.title.trim() || !human.signature.trim(), say: 'Enter a function name' },
    { when: Boolean(problem), say: 'Check the definition' },
    { when: invalid, say: 'Fix the example' },
  ].find(item => item.when)

  return { ownCode, usesPage, seleniumBrowser, problem, missing }
}
function readDraft(
  definition: DraftDefinition,
  written: string | null,
  checks: ActionChecks,
  { environmentId, invalid, selenium }: { environmentId: string; invalid: boolean; selenium: boolean },
  originalTitle?: string,
) {
  const { ownCode, usesPage, seleniumBrowser, problem, missing } = inspectDefinition(
    definition,
    selenium,
    invalid,
    originalTitle,
  )
  const bound = hasBinding(definition, written)
  const { needsExpected, missingInput } = missingValues(definition, ownCode)
  const place = !usesPage || Boolean(environmentId)
  const canSave = !missing && !missingInput
  const complete = canSave && !needsExpected
  return {
    canSave,
    verified: checks.passed && complete,
    canTry: complete && bound && place,
    needsExpected,
    ownCode,
    problem,
    status: missing?.say ?? runStatus(ownCode, bound, checks, missingInput, needsExpected),
    usesPage,
    seleniumBrowser,
  }
}

type SaveFacts = { changed: boolean; hasCode: boolean; linked: boolean; ownCode: boolean; written: boolean }

/** Saving code clears its checks, so it is saved only when there is something to save. */
function needsCodeSave(purpose: 'keep' | 'open' | 'try', facts: SaveFacts) {
  if (!facts.ownCode) return false
  if (!facts.hasCode) return facts.written || purpose !== 'keep'
  // Before a try, saving also picks up what was saved in the other editor a moment ago.
  return facts.changed || (facts.linked && purpose === 'try')
}

/** Looks for saves made in the other editor, about every second and as soon as the person comes back. */
function useEditorChecks(active: boolean, look: () => Promise<unknown>) {
  const check = useEffectEvent(look)
  useEffect(() => {
    if (!active) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = async () => {
      clearTimeout(timer)
      // Look again later when AppraiseJS doesn't answer.
      await check().catch(() => undefined)
      if (!stopped) timer = setTimeout(next, EDITOR_CHECK_MS)
    }
    void next()
    // A hidden tab runs its timers rarely.
    window.addEventListener('focus', next)
    return () => {
      stopped = true
      clearTimeout(timer)
      window.removeEventListener('focus', next)
    }
  }, [active])
}

/** Runs one request at a time and says so when it doesn't finish. */
function useWork() {
  const [work, setWork] = useState<Work | null>(null)
  const during = async <Result>(kind: Work, title: string, run: () => Promise<Result>) => {
    setWork(kind)
    try {
      return await run()
    } catch {
      toast({ title, description: 'The request didn’t finish. Your work is still here.', variant: 'destructive' })
      return null
    } finally {
      setWork(null)
    }
  }
  return { during, setAgentWorking: (working: boolean) => setWork(working ? 'agent' : null), work }
}

/** The link to VS Code or Cursor. `take` saves the code that comes back and says whether it was stored. */
function useLinkedEditor(
  initial: ActionEditor | null,
  draft: DraftRecord | null,
  paused: boolean,
  take: (draft: DraftRecord, handlerSource: string) => Promise<boolean>,
) {
  const [editor, setEditor] = useState(initial)
  const [broughtIn, setBroughtIn] = useState(false)
  const checking = useRef(false)
  const refusedSource = useRef<string | null>(null)

  const takeOnce = async (linked: DraftRecord, handlerSource: string | null) => {
    if (handlerSource === null || handlerSource === refusedSource.current) return false
    const taken = await take(linked, handlerSource)
    refusedSource.current = taken ? null : handlerSource
    if (taken) setBroughtIn(true)
    return taken
  }
  /** Brings in what was saved in the other editor. True when the code changed. */
  const bringIn = async () => {
    if (!draft || !editor || checking.current) return false
    checking.current = true
    try {
      const changes = await readEditorChanges(draft.id)
      if (!changes) return false
      if (!changes.editor) setEditor(null)
      return await takeOnce(draft, changes.handlerSource)
    } finally {
      checking.current = false
    }
  }
  useEditorChecks(editor !== null && !paused, bringIn)

  return {
    bringIn,
    broughtIn,
    editor,
    open: async (saved: DraftRecord, next: ActionEditor) => {
      const opened = await openDraftIn(saved.id, next)
      if (!opened) return
      setBroughtIn(false)
      setEditor(opened)
    },
    close: async () => {
      if (!draft) return
      await bringIn()
      if (await closeOtherEditor(draft.id)) setEditor(null)
    },
    /** The agent closed the link before it changed the code. */
    closed: () => setEditor(null),
  }
}

function usePublishing(draft: DraftRecord | null, during: ReturnType<typeof useWork>['during']) {
  const router = useRouter()
  const [published, setPublished] = useState<{ id: string; version: string; signature: string } | null>(null)
  const publish = () =>
    during('publishing', 'Not published', async () => {
      const receipt = draft && (await publishDraft(draft))
      if (!receipt) return
      const { step, definitionHash } = receipt
      setPublished({ ...step, signature: draftSignature(draft.definition) })
      const query = new URLSearchParams({ id: step.id, version: step.version, definitionHash })
      router.replace(`/actions/published?${query.toString()}`)
    })
  return { publish, published }
}

/** Which example fields hold something that can't be read as a value. */
function useExampleValidity() {
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set())
  return {
    invalid: invalid.size > 0,
    reset: () => setInvalid(new Set()),
    set: (key: string, valid: boolean) =>
      setInvalid(current => new Set([...[...current].filter(item => item !== key), ...(valid ? [] : [key])])),
  }
}

/** An incomplete definition that cannot be saved yet. The agent still gets to see it. */
function unsavedWork(definition: DraftDefinition, written: string | null) {
  if (isUntouched(definition, written)) return null
  const { inputs, outputs, intent } = definition
  return {
    title: intent.title,
    description: intent.description,
    inputs: inputs.map(({ name, type, required, description }) => ({ name, type, required, description })),
    outputs: outputs.map(({ name, type }) => ({ name, type })),
    code: written ?? draftHandlerBoilerplate(definition),
  }
}

/** Tells the page about a new draft once, whoever saved it first. */
function useAnnouncement(savedId: string | undefined, onCreated: ActionDraftOptions['onCreated']) {
  const known = useRef(savedId)
  return (draftId: string) => {
    if (known.current === draftId) return
    known.current = draftId
    onCreated?.(draftId)
  }
}

/** The draft behind the create screen: its text, its code, what was saved, tried and opened in another editor. */
function canPublish(verified: boolean, dirty: boolean, busy: boolean, saved: Saved) {
  return verified && !dirty && !busy && saved.draft !== null
}
export function useActionDraft(options: ActionDraftOptions) {
  const offer = options.proposal?.scope
  const [start] = useState(() => starting(options))
  const [definition, setDefinition] = useState(start.definition)
  // Starter code the person hasn't changed isn't stored, so it keeps up with the definition.
  const [written, setWritten] = useState(start.written)
  const [saved, setSaved] = useState(start.saved)
  const [checks, setChecks] = useState(start.checks)
  const [adoptedRevision, setAdoptedRevision] = useState(0)
  const [target, setTarget] = useState(start.target)
  const examples = useExampleValidity()
  const { during, setAgentWorking, work } = useWork()
  const announce = useAnnouncement(start.saved.draft?.id, options.onCreated)

  const { publish, published } = usePublishing(saved.draft, during)

  const source = written ?? starterCode(definition, options)
  const managed = useMemo(() => applyManagedStepMetadata(definition), [definition])
  const dirty = draftFingerprint(managed, source) !== saved.fingerprint
  const reading = readDraft(
    definition,
    written,
    checks,
    {
      environmentId: target.environmentId,
      invalid: examples.invalid,
      selenium: draftEngine(options) === 'SELENIUM',
    },
    saved.draft?.definition.intent.title,
  )

  const change = (update: (current: DraftDefinition) => DraftDefinition) => {
    setChecks(untried)
    setDefinition(update)
  }
  const changeSource = (next: string) => {
    if (next === source) return
    setChecks(untried)
    setWritten(next)
  }

  /** Saves the code and starts its checks over. The result is the code that was stored. */
  const storeCode = async (draft: DraftRecord, handlerSource: string) => {
    const stored = await saveCode(draft, handlerSource)
    const fingerprint = draftFingerprint(applyManagedStepMetadata(draft.definition), stored?.handlerSource ?? '')
    setChecks(untried)
    // Keep the draft even when its code wasn't saved, or the next save would make a second one.
    setSaved(current => ({ draft: stored?.draft ?? draft, fingerprint, hasCode: current.hasCode || stored !== null }))
    return stored
  }
  const linked = useLinkedEditor(start.editor, saved.draft, work !== null, async (draft, handlerSource) => {
    const stored = await storeCode(draft, handlerSource)
    if (stored !== null) setWritten(stored.handlerSource)
    return stored !== null
  })

  const store = async (purpose: 'keep' | 'open' | 'try'): Promise<DraftRecord | null> => {
    const draft = await saveDefinition(saved.draft, managed, offer)
    if (!draft) return null
    announce(draft.id)
    const saveIt = needsCodeSave(purpose, {
      changed: dirty || draft !== saved.draft,
      hasCode: saved.hasCode,
      linked: linked.editor !== null,
      ownCode: reading.ownCode,
      written: written !== null || managed.agent.examples.some(example => Boolean(example.expected)),
    })
    if (!saveIt) {
      setSaved({ ...saved, draft, fingerprint: draftFingerprint(managed, source) })
      return draft
    }
    const stored = await storeCode(draft, source)
    if (stored === null) return null
    if (stored.handlerSource !== source) setWritten(stored.handlerSource)
    return stored.draft
  }

  const save = async () => {
    const draft = await during('saving', 'Draft not saved', () => store('keep'))
    if (draft) toast({ title: 'Draft saved' })
  }

  const attempt = () =>
    during('trying', 'Couldn’t try the action', async () => {
      setChecks(untried)
      const draft = await store('try')
      const result = draft && (await tryDraft(draft, target))
      if (!result) return
      // The checked definition carries the code's hashes, which publishing compares.
      setDefinition(result.draft.definition)
      setSaved(current => ({ ...current, draft: result.draft }))
      setChecks(result.checks)
    })

  /** Saves what is here before the agent works on it. Null when it can't, after saying why. */
  const prepareForAgent = async (): Promise<Pick<ActionChatRequest, 'draftId' | 'unsaved'> | null> => {
    if (reading.canSave && (dirty || !saved.draft)) {
      const draft = await during('saving', 'Draft not saved', () => store('keep'))
      return draft && { draftId: draft.id, unsaved: null }
    }
    if (saved.draft && dirty) {
      toast({ title: reading.status, description: 'Then the agent can work on it.', variant: 'destructive' })
      return null
    }
    await linked.bringIn()
    if (saved.draft) return { draftId: saved.draft.id, unsaved: null }
    return { draftId: null, unsaved: unsavedWork(definition, written) }
  }

  /** Shows what the agent saved, in place of what was here. */
  const adopt = ({ checks, draft, handlerSource, path }: ActionChatDraft) => {
    linked.closed()
    examples.reset()
    setAdoptedRevision(draft.revision)
    setDefinition(draft.definition)
    setWritten(handlerSource)
    setSaved({
      draft,
      fingerprint: draftFingerprint(applyManagedStepMetadata(draft.definition), handlerSource),
      hasCode: true,
    })
    setChecks(checks)
    setTarget(current => ({ ...current, path }))
    announce(draft.id)
  }

  const openIn = (next: ActionEditor) =>
    during('opening', `${next.name} didn’t open`, async () => {
      const draft = await store('open')
      if (draft) await linked.open(draft, next)
    })

  /** False when newer code just arrived, so nobody publishes code they haven't seen. */
  const readyToReview = async () => !(await linked.bringIn())

  const startFrom = (template: ActionTemplate) => {
    change(template.apply)
    setWritten(template.code)
    setTarget(current => ({ ...current, path: template.path }))
  }

  return {
    adopt,
    adoptedRevision,
    attempt,
    broughtIn: linked.broughtIn,
    ...reading,
    playwright: draftEngine(options) !== 'SELENIUM',
    canPublish: canPublish(reading.verified, dirty, Boolean(work), saved),
    change,
    changeSource,
    checks,
    definition,
    dirty,
    editHere: linked.close,
    editor: linked.editor,
    isNew: isUntouched(definition, written),
    openIn,
    prepareForAgent,
    publish,
    published,
    readyToReview,
    save,
    savedDraft: saved.draft,
    setExampleValidity: examples.set,
    setAgentWorking,
    setTarget: (next: Parameters<typeof setTarget>[0]) => {
      setChecks(untried)
      setTarget(next)
    },
    source,
    startFrom,
    status: workStatus(work) ?? reading.status,
    target,
    work,
  }
}

export type ActionDraft = ReturnType<typeof useActionDraft>
