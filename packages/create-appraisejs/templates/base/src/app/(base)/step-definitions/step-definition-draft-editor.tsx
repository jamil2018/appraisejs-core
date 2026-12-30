'use client'

import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { useRouter } from 'next/navigation'

import {
  createStepDefinitionDraftAction,
  previewStepDefinitionDraftAction,
  publishStepDefinitionDraftAction,
  readStepDefinitionDraftAction,
  reviewStepDefinitionDraftAction,
  saveStepDefinitionDraftArtifactAction,
  reviseStepDefinitionDraftAction,
  tryStepDefinitionDraftAction,
  validateStepDefinitionDraftAction,
} from '@/actions/step-definition/step-definition-actions'
import type { EditorPrefill, StepDraftOffer } from '@/services/conversation/editor-handoff'
import { withProjectScope } from '@/lib/project-scope'
import { toast } from '@/hooks/use-toast'
import type { ActionResponse } from '@/types/form/actionHandler'
import {
  createHumanStepDraft,
  applyManagedStepMetadata,
  canonicalDraftDefinitionJson,
  reconcileNamedInputs,
  draftContractSource,
  draftHandlerBoilerplate,
  type DraftDefinition,
} from './step-definition-draft-helpers'
import type { ActionTry, ActionTryEnvironment, ActionTryTarget } from './action-try-panel'
import { PublishedStepSuccess, WizardPanel, WizardSidebar } from './step-definition-draft-phases'

export type StepDefinitionEditorDraft = {
  id: string
  revision: number
  definition: DraftDefinition
  artifact?: { handlerSource?: string; examples?: Array<{ name?: string }> } | null
}
type Proposal = { scope: StepDraftOffer; prefill: Extract<EditorPrefill, { kind: 'step-definition' }> }
type DraftRecord = { id: string; revision: number; definition?: DraftDefinition }
type TryData = {
  revision?: number
  diagnostics?: string[]
  conformance?: { passed?: boolean }
  tries?: ActionTry[]
}
type PublicationData = { step: { id: string; version: string }; definitionHash: string }
type TriedDraftState = Omit<TryData, 'revision'> & {
  revision: number
  definition?: DraftDefinition
}
type DraftSetter = (draft: DraftRecord | null) => void
type DefinitionSetter = (definition: DraftDefinition | ((current: DraftDefinition) => DraftDefinition)) => void
type BooleanSetter = (value: boolean) => void
type DiagnosticsSetter = (diagnostics: string[]) => void
type PreviewSetter = (preview: unknown) => void
type ArtifactFingerprintSetter = (fingerprint: string | null) => void
type PublishedStep = { id: string; version: string; signature: string }
type PublishedSetter = (published: PublishedStep | null) => void
type Router = { push: (href: string) => void; replace: (href: string) => void }

function sameDefinition(left: DraftDefinition | undefined, right: DraftDefinition) {
  return left !== undefined && canonicalDraftDefinitionJson(left) === canonicalDraftDefinitionJson(right)
}

function actionError(response: ActionResponse) {
  return response.error ?? response.message ?? 'The Step Definition request failed.'
}

function hasDefinitionDetails(definition: DraftDefinition) {
  return Boolean(
    definition.intent.title.trim() &&
    definition.intent.description.trim() &&
    definition.human.signature.trim() &&
    definition.inputs.every(input => input.description.trim()),
  )
}

function hasExecutionDetails(definition: DraftDefinition, handlerSource: string) {
  if (definition.execution.kind === 'unbound') return false
  if (definition.execution.kind === 'reviewed-extension')
    return Boolean(handlerSource.trim() && handlerSource.trim() !== draftHandlerBoilerplate(definition).trim())
  if (definition.execution.kind === 'operation') {
    return Boolean(definition.execution.handlerId.trim() && definition.execution.handlerVersion.trim())
  }
  return (
    definition.execution.steps.length > 0 &&
    definition.execution.steps.every(
      step => step.step.id.trim() && step.step.version.trim() && /^sha256:[a-f0-9]{64}$/.test(step.step.definitionHash),
    )
  )
}

async function saveDraftArtifact(
  draft: DraftRecord,
  handlerSource: string,
  exampleName: string,
  definition: DraftDefinition,
) {
  const response = await saveStepDefinitionDraftArtifactAction({
    draftId: draft.id,
    expectedRevision: draft.revision,
    artifact: {
      handlerSource,
      examples: [{ name: exampleName, inputs: definition.agent.examples[0]?.inputs ?? {} }],
    },
  })
  if (!response.success)
    toast({ title: 'Source not saved', description: actionError(response), variant: 'destructive' })
  return response.success
}

function artifactFingerprint(handlerSource: string, exampleName: string, definition: DraftDefinition) {
  const artifactDefinition =
    definition.execution.kind === 'reviewed-extension'
      ? {
          ...definition,
          execution: {
            ...definition.execution,
            sourceHash: `sha256:${'0'.repeat(64)}`,
            compiledHash: `sha256:${'0'.repeat(64)}`,
          },
        }
      : definition
  return JSON.stringify({
    definition: canonicalDraftDefinitionJson(artifactDefinition),
    handlerSource,
    examples: [{ name: exampleName, inputs: definition.agent.examples[0]?.inputs ?? {} }],
  })
}

async function tryAndReadDraft(draft: DraftRecord, target?: ActionTryTarget): Promise<TriedDraftState | null> {
  const response = await tryStepDefinitionDraftAction({
    draftId: draft.id,
    expectedRevision: draft.revision,
    ...(target ? { target } : {}),
  })
  if (!response.success) {
    toast({ title: 'Couldn’t try the action', description: actionError(response), variant: 'destructive' })
    return null
  }
  const tried = response.data as TryData
  const refreshed = await readStepDefinitionDraftAction(draft.id)
  const record = refreshed.data as DraftRecord
  return { ...tried, revision: tried.revision ?? record.revision, definition: record.definition }
}

async function saveDefinitionRecord(
  draft: DraftRecord | null,
  managedDefinition: DraftDefinition,
  offer?: StepDraftOffer,
): Promise<DraftRecord | null> {
  if (draft && sameDefinition(draft.definition, managedDefinition)) return draft
  const response = draft
    ? await reviseStepDefinitionDraftAction({
        draftId: draft.id,
        expectedRevision: draft.revision,
        definition: managedDefinition,
      })
    : offer
      ? await createStepDefinitionDraftAction(managedDefinition, offer)
      : await createStepDefinitionDraftAction(managedDefinition)
  if (response.success) return response.data as DraftRecord
  toast({ title: 'Draft not saved', description: actionError(response), variant: 'destructive' })
  return null
}

async function saveChangedArtifact({
  definition,
  exampleName,
  handlerSource,
  record,
  savedArtifactFingerprint,
  setSavedArtifactFingerprint,
}: {
  definition: DraftDefinition
  exampleName: string
  handlerSource: string
  record: DraftRecord
  savedArtifactFingerprint: string | null
  setSavedArtifactFingerprint: ArtifactFingerprintSetter
}) {
  if (definition.execution.kind !== 'reviewed-extension') {
    setSavedArtifactFingerprint(null)
    return true
  }
  const nextFingerprint = artifactFingerprint(handlerSource, exampleName, definition)
  if (savedArtifactFingerprint === nextFingerprint) return true
  if (!(await saveDraftArtifact(record, handlerSource, exampleName, definition))) return false
  setSavedArtifactFingerprint(nextFingerprint)
  return true
}

type PersistDraftInput = {
  canSave: boolean
  draft: DraftRecord | null
  definition: DraftDefinition
  exampleName: string
  handlerSource: string
  managedDefinition: DraftDefinition
  router: Router
  savedArtifactFingerprint: string | null
  setBusy: BooleanSetter
  setDraft: DraftSetter
  setSavedArtifactFingerprint: ArtifactFingerprintSetter
  targetStage?: number
  offer?: StepDraftOffer
  manageBusy?: boolean
}

async function persistDraftData({
  draft,
  definition,
  exampleName,
  handlerSource,
  managedDefinition,
  router,
  savedArtifactFingerprint,
  setDraft,
  setSavedArtifactFingerprint,
  targetStage,
  offer,
}: Omit<PersistDraftInput, 'canSave' | 'manageBusy' | 'setBusy'>): Promise<DraftRecord | null> {
  const record = await saveDefinitionRecord(draft, managedDefinition, offer)
  if (!record) return null
  if (record !== draft) setDraft({ id: record.id, revision: record.revision, definition: managedDefinition })
  const artifactSaved =
    (!draft && offer) ||
    (await saveChangedArtifact({
      definition,
      exampleName,
      handlerSource,
      record,
      savedArtifactFingerprint,
      setSavedArtifactFingerprint,
    }))
  if (!artifactSaved) return null
  if (!draft) {
    const stageQuery = targetStage === undefined ? '' : `?stage=${targetStage}`
    const href = `/step-definitions/drafts/${record.id}${stageQuery}`
    router.push(offer ? withProjectScope(href, offer.projectId) : href)
  }
  toast({ title: 'Draft saved', description: `Revision ${record.revision} is ready to resume.` })
  return record
}

async function persistDraft({ canSave, manageBusy = true, setBusy, ...input }: PersistDraftInput) {
  if (!canSave) return null
  if (manageBusy) setBusy(true)
  try {
    return await persistDraftData(input)
  } catch {
    toast({
      title: 'Draft not saved',
      description: 'The save request did not complete. Your edits are still available.',
      variant: 'destructive',
    })
    return null
  } finally {
    if (manageBusy) setBusy(false)
  }
}

async function validateBoundDraft(id: string) {
  const result = await validateStepDefinitionDraftAction(id)
  const report = result.data as { valid?: boolean; blockers?: { message: string }[] } | undefined
  if (result.success && report?.valid) return []
  if (report?.blockers?.length) return report.blockers.map(blocker => blocker.message)
  return [actionError(result)]
}

async function compileDraft({
  definition,
  exampleName,
  handlerSource,
  persist,
  setConformancePassed,
  setDefinition,
  setDiagnostics,
  setDraft,
  setBusy,
  setSavedArtifactFingerprint,
  setTries,
  tryTarget,
}: {
  setTries: (tries: ActionTry[]) => void
  tryTarget: ActionTryTarget
  definition: DraftDefinition
  exampleName: string
  handlerSource: string
  persist: () => Promise<DraftRecord | null>
  setConformancePassed: BooleanSetter
  setDefinition: DefinitionSetter
  setDiagnostics: DiagnosticsSetter
  setDraft: DraftSetter
  setBusy: BooleanSetter
  setSavedArtifactFingerprint: ArtifactFingerprintSetter
}) {
  setBusy(true)
  try {
    setConformancePassed(false)
    setTries([])
    const saved = await persist()
    if (!saved) return
    if (definition.execution.kind !== 'reviewed-extension') {
      const diagnostics = await validateBoundDraft(saved.id)
      setDiagnostics(diagnostics)
      setConformancePassed(diagnostics.length === 0)
      return
    }
    const usesPage = definition.execution.runtime === 'browser'
    const compiled = await tryAndReadDraft(saved, usesPage ? tryTarget : undefined)
    if (!compiled) return
    const { conformance, definition: checked = definition, diagnostics = [], revision, tries = [] } = compiled
    setDiagnostics(diagnostics)
    setTries(tries)
    setConformancePassed(conformance?.passed === true)
    setDraft({ id: saved.id, revision, definition: checked })
    setSavedArtifactFingerprint(artifactFingerprint(handlerSource, exampleName, checked))
    setDefinition(checked)
  } catch {
    toast({
      title: 'Couldn’t try the action',
      description: 'The request did not complete. Your draft is unchanged.',
      variant: 'destructive',
    })
  } finally {
    setBusy(false)
  }
}

async function preparePublicationReview({
  draft,
  setBusy,
  setPreview,
}: {
  draft: DraftRecord | null
  setBusy: BooleanSetter
  setPreview: PreviewSetter
}) {
  if (!draft) return
  setBusy(true)
  try {
    const validation = await validateStepDefinitionDraftAction(draft.id)
    if (!(validation.data as { valid?: boolean })?.valid) {
      toast({ title: 'Draft has blockers', description: actionError(validation), variant: 'destructive' })
      return
    }
    const previewResponse = await previewStepDefinitionDraftAction(draft.id)
    if (!previewResponse.success) {
      toast({ title: 'Preview unavailable', description: actionError(previewResponse), variant: 'destructive' })
      return
    }
    setPreview(previewResponse.data)
  } catch {
    toast({
      title: 'Preview unavailable',
      description: 'The review request did not complete. Your draft is unchanged.',
      variant: 'destructive',
    })
  } finally {
    setBusy(false)
  }
}

async function publishReviewedDraft({
  definition,
  draft,
  router,
  setBusy,
  setPublished,
}: {
  definition: DraftDefinition
  draft: DraftRecord | null
  router: Router
  setBusy: BooleanSetter
  setPublished: PublishedSetter
}) {
  if (!draft) return
  setBusy(true)
  try {
    const review = await reviewStepDefinitionDraftAction({
      draftId: draft.id,
      expectedRevision: draft.revision,
    })
    if (!review.success) {
      toast({ title: 'Review failed', description: actionError(review), variant: 'destructive' })
      return
    }
    const publication = await publishStepDefinitionDraftAction({
      draftId: draft.id,
      expectedRevision: draft.revision,
    })
    if (!publication.success) {
      toast({ title: 'Publication failed', description: actionError(publication), variant: 'destructive' })
      return
    }
    toast({
      title: 'Step Definition published',
      description: `${definition.identity.id}@${definition.identity.version}`,
    })
    const receiptData = publication.data as PublicationData
    setPublished({
      id: receiptData.step.id,
      version: receiptData.step.version,
      signature: definition.human.signature,
    })
    const receipt = new URLSearchParams({
      id: receiptData.step.id,
      version: receiptData.step.version,
      definitionHash: receiptData.definitionHash,
    })
    router.replace(`/step-definitions/published?${receipt.toString()}`)
  } catch {
    toast({
      title: 'Publication failed',
      description: 'The publication request did not complete. Your reviewed draft is still available.',
      variant: 'destructive',
    })
  } finally {
    setBusy(false)
  }
}

function useEditorActions({
  offer,
  canSave,
  definition,
  draft,
  exampleName,
  handlerSource,
  managedDefinition,
  router,
  savedArtifactFingerprint,
  setBusy,
  setConformancePassed,
  setCompiledDefinition,
  setDefinition,
  setDiagnostics,
  setDraft,
  setPublished,
  setPreview,
  setSavedArtifactFingerprint,
  setTries,
  tryTarget,
}: {
  setTries: (tries: ActionTry[]) => void
  tryTarget: ActionTryTarget
  offer?: StepDraftOffer
  canSave: boolean
  definition: DraftDefinition
  draft: DraftRecord | null
  exampleName: string
  handlerSource: string
  managedDefinition: DraftDefinition
  router: Router
  savedArtifactFingerprint: string | null
  setBusy: BooleanSetter
  setConformancePassed: BooleanSetter
  setCompiledDefinition: DefinitionSetter
  setDefinition: DefinitionSetter
  setDiagnostics: DiagnosticsSetter
  setDraft: DraftSetter
  setPublished: PublishedSetter
  setPreview: PreviewSetter
  setSavedArtifactFingerprint: ArtifactFingerprintSetter
}) {
  const patchDefinition = (patch: Partial<DraftDefinition>) => setDefinition(current => ({ ...current, ...patch }))
  const patchIntent = (patch: Partial<DraftDefinition['intent']>) =>
    setDefinition(current => ({ ...current, intent: { ...current.intent, ...patch } }))
  const persist = (targetStage?: number) =>
    persistDraft({
      offer,
      canSave,
      definition,
      draft,
      exampleName,
      handlerSource,
      managedDefinition,
      router,
      savedArtifactFingerprint,
      setBusy,
      setDraft,
      setSavedArtifactFingerprint,
      targetStage,
    })
  const persistForCompile = () =>
    persistDraft({
      offer,
      canSave,
      definition,
      draft,
      exampleName,
      handlerSource,
      managedDefinition,
      router,
      savedArtifactFingerprint,
      setBusy,
      setDraft,
      setSavedArtifactFingerprint,
      manageBusy: false,
    })
  const compile = () =>
    compileDraft({
      definition,
      exampleName,
      handlerSource,
      persist: persistForCompile,
      setConformancePassed,
      setDefinition: setCompiledDefinition,
      setDiagnostics,
      setDraft,
      setBusy,
      setSavedArtifactFingerprint,
      setTries,
      tryTarget,
    })
  const prepareReview = () => preparePublicationReview({ draft, setBusy, setPreview })
  const publish = () => publishReviewedDraft({ draft, definition, router, setBusy, setPublished })
  return { compile, patchDefinition, patchIntent, persist, prepareReview, publish }
}

function initialDraftRecord(initialDraft?: StepDefinitionEditorDraft) {
  return initialDraft
    ? { id: initialDraft.id, revision: initialDraft.revision, definition: initialDraft.definition }
    : null
}
function initialDefinition(initialDraft?: StepDefinitionEditorDraft, proposal?: Proposal) {
  if (initialDraft) return initialDraft.definition
  const base = createHumanStepDraft()
  if (!proposal) return base
  const { title, description, signature } = proposal.prefill
  return reconcileNamedInputs({ ...base, intent: { ...base.intent, title, description } }, signature)
}
function initialHandlerSource(initialDraft?: StepDefinitionEditorDraft, proposal?: Proposal) {
  return initialDraft?.artifact?.handlerSource ?? draftHandlerBoilerplate(initialDefinition(initialDraft, proposal))
}
function initialExampleName(initialDraft?: StepDefinitionEditorDraft) {
  return initialDraft?.artifact?.examples?.[0]?.name ?? 'Happy path'
}
function initialArtifactFingerprint(initialDraft?: StepDefinitionEditorDraft) {
  if (!initialDraft?.artifact) return null
  return artifactFingerprint(
    initialHandlerSource(initialDraft),
    initialExampleName(initialDraft),
    initialDefinition(initialDraft),
  )
}
function draftReadiness(
  definition: DraftDefinition,
  handlerSource: string,
  exampleName: string,
  conformancePassed: boolean,
) {
  const definitionReady = hasDefinitionDetails(definition)
  const executionReady = hasExecutionDetails(definition, handlerSource)
  const verificationReady = Boolean(exampleName.trim() && conformancePassed)
  return {
    definitionReady,
    stageReady: [
      definitionReady,
      definitionReady && executionReady,
      definitionReady && executionReady && verificationReady,
      false,
    ],
  }
}

function draftCanSave(stage: number, definitionReady: boolean, stageReady: boolean[], exampleName: string) {
  return stage === 0 ? definitionReady : stageReady[1] === true && Boolean(exampleName.trim())
}

/** Starter code the person hasn't changed isn't stored, so it keeps up with the sentence and the settings. */
function useHandlerSource(definition: DraftDefinition, initial: () => string) {
  const [written, setWritten] = useState<string | null>(() => {
    const source = initial()
    return source === draftHandlerBoilerplate(definition) ? null : source
  })
  return [written ?? draftHandlerBoilerplate(definition), setWritten] as const
}

function useActionTry(environments: ActionTryEnvironment[]) {
  const [tryTarget, setTryTarget] = useState<ActionTryTarget>({ environmentId: environments[0]?.id ?? '', path: '/' })
  const [tries, setTries] = useState<ActionTry[]>([])
  return { setTries, setTryTarget, tries, tryTarget }
}

function useDraftEditorState(
  environments: ActionTryEnvironment[],
  initialDraft?: StepDefinitionEditorDraft,
  initialStage = 0,
  proposal?: Proposal,
) {
  const [stage, setStage] = useState(initialStage)
  const [draft, setDraft] = useState<DraftRecord | null>(() => initialDraftRecord(initialDraft))
  const [definition, setDefinition] = useState<DraftDefinition>(() => initialDefinition(initialDraft, proposal))
  const [handlerSource, setHandlerSource] = useHandlerSource(definition, () =>
    initialHandlerSource(initialDraft, proposal),
  )
  const { setTries, setTryTarget, tries, tryTarget } = useActionTry(environments)
  const [exampleName, setExampleName] = useState(() => initialExampleName(initialDraft))
  const [diagnostics, setDiagnostics] = useState<string[]>([])
  const [conformancePassed, setConformancePassed] = useState(false)
  const [preview, setPreview] = useState<unknown>(null)
  const [savedArtifactFingerprint, setSavedArtifactFingerprint] = useState<string | null>(() =>
    initialArtifactFingerprint(initialDraft),
  )
  const [published, setPublished] = useState<PublishedStep | null>(null)
  const [busy, setBusy] = useState(false)
  const generatedContract = useMemo(() => draftContractSource(definition), [definition])
  const managedDefinition = useMemo(() => applyManagedStepMetadata(definition), [definition])
  const { definitionReady, stageReady } = draftReadiness(definition, handlerSource, exampleName, conformancePassed)
  const canSave = draftCanSave(stage, definitionReady, stageReady, exampleName)
  const state = {
    busy,
    canSave,
    conformancePassed,
    definition,
    diagnostics,
    draft,
    exampleName,
    generatedContract,
    handlerSource,
    managedDefinition,
    preview,
    published,
    savedArtifactFingerprint,
    stage,
    stageReady,
    tries,
    tryTarget,
  }
  const actions = {
    setBusy,
    setConformancePassed,
    setDefinition,
    setDiagnostics,
    setDraft,
    setExampleName,
    setHandlerSource,
    setPreview,
    setPublished,
    setSavedArtifactFingerprint,
    setStage,
    setTries,
    setTryTarget,
  }
  return [state, actions] as const
}

const noEnvironments: ActionTryEnvironment[] = []

export function StepDefinitionDraftEditor({
  environments = noEnvironments,
  initialDraft,
  initialStage,
  proposal,
}: {
  /** Where an action that uses the page can be tried. */
  environments?: ActionTryEnvironment[]
  proposal?: Proposal
  initialDraft?: StepDefinitionEditorDraft
  initialStage?: number
}) {
  const router = useRouter()
  const [editorState, editorActions] = useDraftEditorState(environments, initialDraft, initialStage, proposal)
  const {
    busy,
    canSave,
    conformancePassed,
    definition,
    diagnostics,
    draft,
    exampleName,
    generatedContract,
    handlerSource,
    managedDefinition,
    preview,
    published,
    savedArtifactFingerprint,
    stage,
    stageReady,
    tries,
    tryTarget,
  } = editorState
  const {
    setBusy,
    setConformancePassed,
    setDefinition,
    setDiagnostics,
    setDraft,
    setExampleName,
    setHandlerSource,
    setPreview,
    setPublished,
    setSavedArtifactFingerprint,
    setStage,
    setTries,
    setTryTarget,
  } = editorActions

  const invalidateEvidence = () => {
    setConformancePassed(false)
    setDiagnostics([])
    setTries([])
    setPreview(null)
  }
  const setAuthoredDefinition: DefinitionSetter = update => {
    invalidateEvidence()
    setDefinition(update)
  }
  const setAuthoredHandlerSource: Dispatch<SetStateAction<string>> = update => {
    invalidateEvidence()
    setHandlerSource(current =>
      typeof update === 'function' ? update(current ?? draftHandlerBoilerplate(definition)) : update,
    )
  }
  const setAuthoredExampleName: typeof setExampleName = update => {
    invalidateEvidence()
    setExampleName(update)
  }

  const { compile, patchDefinition, patchIntent, persist, prepareReview, publish } = useEditorActions({
    offer: proposal?.scope,
    canSave,
    definition,
    draft,
    exampleName,
    handlerSource,
    managedDefinition,
    router,
    savedArtifactFingerprint,
    setBusy,
    setConformancePassed,
    setCompiledDefinition: setDefinition,
    setDefinition: setAuthoredDefinition,
    setDiagnostics,
    setDraft,
    setPublished,
    setPreview,
    setSavedArtifactFingerprint,
    setTries,
    tryTarget,
  })

  if (published) return <PublishedStepSuccess published={published} />

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <WizardSidebar draft={draft} stage={stage} stageReady={stageReady} onStageChange={setStage} />
      <WizardPanel
        focusTitle={Boolean(proposal && !draft)}
        busy={busy}
        canSave={canSave}
        conformancePassed={conformancePassed}
        definition={definition}
        diagnostics={diagnostics}
        draft={draft}
        environments={environments}
        exampleName={exampleName}
        generatedContract={generatedContract}
        handlerSource={handlerSource}
        onCompile={compile}
        onPersist={persist}
        onPrepareReview={prepareReview}
        onPublish={publish}
        patchDefinition={patchDefinition}
        patchIntent={patchIntent}
        preview={preview}
        setDefinition={setAuthoredDefinition}
        setExampleName={setAuthoredExampleName}
        setHandlerSource={setAuthoredHandlerSource}
        setStage={setStage}
        setTryTarget={setTryTarget}
        stage={stage}
        stageReady={stageReady}
        tries={tries}
        tryTarget={tryTarget}
      />
    </div>
  )
}
