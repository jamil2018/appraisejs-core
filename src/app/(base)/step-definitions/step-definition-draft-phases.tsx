'use client'

import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactElement,
  type SetStateAction,
} from 'react'
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Code2, Layers3, Save, Settings2 } from 'lucide-react'
import Link from 'next/link'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  rejectReadyStepDefinitionSelectionAction,
  searchReadyStepDefinitionContractsAction,
} from '@/actions/step-definition/step-definition-actions'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  compositionChildFromContract,
  normalizeCompositionChildren,
  type ReadyCompositionChildContract,
} from '@/lib/step-definition/composition-authoring'
import {
  ActionTryResults,
  ActionTryTargetFields,
  type ActionTry,
  type ActionTryEnvironment,
  type ActionTryTarget,
} from './action-try-panel'
import { StepDefinitionCodeEditor } from './step-definition-code-editor'
import { reconcileNamedInputs, updateStepInputType, type DraftDefinition } from './step-definition-draft-helpers'

type SetDefinition = Dispatch<SetStateAction<DraftDefinition>>
type PatchDefinition = (patch: Partial<DraftDefinition>) => void
type Runtime = 'browser' | 'api' | 'node' | 'database'

const executionLabels: Record<DraftDefinition['execution']['kind'], string> = {
  'reviewed-extension': 'Custom code',
  operation: 'Existing AppraiseJS handler',
  composition: 'Combine published steps',
  unbound: 'Decide later',
}
const runtimeLabels: Record<Runtime, string> = {
  browser: 'Browser automation',
  api: 'API service',
  node: 'Node.js',
  database: 'Database worker',
}
const inputTypes = [
  'string',
  'number',
  'boolean',
  'json',
  'locator',
  'environment-ref',
  'stored-value-ref',
  'artifact-ref',
  'reviewed-extension-ref',
] as const
const stages = ['Define behavior', 'Connect implementation', 'Verify readiness', 'Review & publish'] as const
const stageDescriptions = [
  'Describe the reusable behavior and the sentence people will use.',
  'Choose how the behavior runs and complete its generated handler contract.',
  'Try the action with example values and see what it does.',
  'Inspect the exact human and agent projections before publishing.',
]

type DraftReference = { id: string; revision: number } | null
type WizardProps = {
  focusTitle?: boolean
  busy: boolean
  canSave: boolean
  conformancePassed: boolean
  definition: DraftDefinition
  diagnostics: string[]
  draft: DraftReference
  environments: ActionTryEnvironment[]
  exampleName: string
  generatedContract: string
  handlerSource: string
  onCompile: () => void
  onPersist: (targetStage?: number) => Promise<{ id: string; revision: number } | null>
  onPrepareReview: () => void
  onPublish: () => void
  patchDefinition: PatchDefinition
  patchIntent: (patch: Partial<DraftDefinition['intent']>) => void
  preview: unknown
  setDefinition: SetDefinition
  setExampleName: Dispatch<SetStateAction<string>>
  setHandlerSource: Dispatch<SetStateAction<string>>
  setStage: Dispatch<SetStateAction<number>>
  setTryTarget: Dispatch<SetStateAction<ActionTryTarget>>
  stage: number
  stageReady: boolean[]
  tries: ActionTry[]
  tryTarget: ActionTryTarget
}
type WizardPhaseProps = Omit<WizardProps, 'canSave' | 'onPersist' | 'setStage' | 'stageReady'>

export function WizardSidebar({
  draft,
  onStageChange,
  stage,
  stageReady,
}: {
  draft: DraftReference
  onStageChange: Dispatch<SetStateAction<number>>
  stage: number
  stageReady: boolean[]
}) {
  return (
    <Card className="h-fit overflow-hidden">
      <CardHeader className="border-b border-border px-4 pb-4 pt-4">
        <div className="flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-full border border-primary/20 bg-primary/[0.06] text-primary shadow-none">
            <Layers3 className="size-4" />
          </div>
          <div>
            <CardTitle className="text-sm text-foreground">Creation progress</CardTitle>
            <CardDescription className="mt-1 text-xs">
              {draft ? `Draft revision ${draft.revision}` : 'Changes are not saved yet'}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="px-3 pb-3 pt-4">
        <Progress aria-label="Wizard progress" value={((stage + 1) / stages.length) * 100} />
        <ol className="mt-4 space-y-1 text-sm">
          {stages.map((label, index) => (
            <StageButton
              key={label}
              index={index}
              label={label}
              onStageChange={onStageChange}
              ready={stageReady[index]}
              stage={stage}
              unlocked={index === 0 || stageReady[index - 1]}
            />
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}

function StageButton({
  index,
  label,
  onStageChange,
  ready,
  stage,
  unlocked,
}: {
  index: number
  label: string
  onStageChange: Dispatch<SetStateAction<number>>
  ready: boolean
  stage: number
  unlocked: boolean
}) {
  const statusClass = ready
    ? 'border-success-border bg-success-surface text-success'
    : stage === index
      ? 'border-selection-border bg-selection-surface text-selection'
      : 'border-border text-muted-foreground'
  const buttonClass =
    stage === index
      ? 'border-selection-border bg-selection-surface text-selection'
      : 'border-transparent text-foreground hover:border-selection-border hover:bg-selection-surface hover:text-selection disabled:cursor-not-allowed disabled:text-muted-foreground disabled:hover:border-transparent disabled:hover:bg-transparent disabled:hover:text-muted-foreground'
  return (
    <li>
      <button
        type="button"
        disabled={!unlocked}
        className={cn(
          'flex min-h-10 w-full items-center gap-3 rounded-lg border px-2.5 text-left text-xs outline-none transition-colors focus-visible:ring-1 focus-visible:ring-primary',
          buttonClass,
        )}
        aria-current={stage === index ? 'step' : undefined}
        onClick={() => onStageChange(index)}
      >
        <span
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-lg border text-[11px] font-semibold',
            statusClass,
          )}
        >
          {ready ? <CheckCircle2 className="size-3.5" /> : index + 1}
        </span>
        <span className="leading-4">{label}</span>
      </button>
    </li>
  )
}

export function WizardPanel(props: WizardProps) {
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="border-b border-border p-4">
        <CardTitle className="text-base text-foreground">{stages[props.stage]}</CardTitle>
        <CardDescription className="mt-1 max-w-2xl text-xs leading-5">{stageDescriptions[props.stage]}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 p-4">
        <WizardPhase {...props} />
        <WizardFooter {...props} />
      </CardContent>
    </Card>
  )
}

function WizardPhase(props: WizardPhaseProps) {
  if (props.stage === 0)
    return (
      <DefinePhase
        focusTitle={props.focusTitle}
        definition={props.definition}
        patchDefinition={props.patchDefinition}
        patchIntent={props.patchIntent}
        setDefinition={props.setDefinition}
      />
    )
  if (props.stage === 1)
    return (
      <ConnectPhase
        diagnostics={props.diagnostics}
        definition={props.definition}
        generatedContract={props.generatedContract}
        handlerSource={props.handlerSource}
        patchDefinition={props.patchDefinition}
        setDefinition={props.setDefinition}
        setHandlerSource={props.setHandlerSource}
      />
    )
  if (props.stage === 2)
    return (
      <VerifyPhase
        busy={props.busy}
        conformancePassed={props.conformancePassed}
        diagnostics={props.diagnostics}
        definition={props.definition}
        exampleName={props.exampleName}
        environments={props.environments}
        executionKind={props.definition.execution.kind}
        onCompile={props.onCompile}
        setExampleName={props.setExampleName}
        setDefinition={props.setDefinition}
        setTryTarget={props.setTryTarget}
        tries={props.tries}
        tryTarget={props.tryTarget}
      />
    )
  return (
    <PublishPhase
      busy={props.busy}
      conformancePassed={props.conformancePassed}
      definition={props.definition}
      draft={props.draft}
      onPrepareReview={props.onPrepareReview}
      onPublish={props.onPublish}
      preview={props.preview}
    />
  )
}

function WizardFooter({
  busy,
  canSave,
  onPersist,
  setStage,
  stage,
  stageReady,
}: Pick<WizardProps, 'busy' | 'canSave' | 'onPersist' | 'setStage' | 'stage' | 'stageReady'>) {
  const [continuing, setContinuing] = useState(false)
  const continueDraft = async () => {
    setContinuing(true)
    try {
      const saved = await onPersist(stage + 1)
      if (saved) setStage(current => current + 1)
    } finally {
      setContinuing(false)
    }
  }
  const pending = busy || continuing
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
      <Button type="button" variant="outline" disabled={stage === 0} onClick={() => setStage(current => current - 1)}>
        <ChevronLeft className="size-4" />
        Back
      </Button>
      <Button type="button" variant="secondary" onClick={() => void onPersist()} disabled={pending || !canSave}>
        <Save className="size-4" />
        {busy ? 'Saving…' : 'Save draft'}
      </Button>
      <Button
        type="button"
        disabled={stage === stages.length - 1 || !stageReady[stage] || pending}
        onClick={continueDraft}
      >
        {continuing ? 'Saving and continuing…' : 'Save and continue'}
        <ChevronRight className="size-4" />
      </Button>
    </div>
  )
}

export function DefinePhase({
  focusTitle,
  definition,
  patchDefinition,
  patchIntent,
  setDefinition,
}: {
  focusTitle?: boolean
  definition: DraftDefinition
  patchDefinition: PatchDefinition
  patchIntent: (patch: Partial<DraftDefinition['intent']>) => void
  setDefinition: SetDefinition
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title">
          <Input
            autoFocus={focusTitle}
            required
            value={definition.intent.title}
            placeholder="e.g. Send account notification"
            onChange={event => patchIntent({ title: event.target.value })}
          />
        </Field>
        <Field label="Purpose" wide>
          <Textarea
            required
            value={definition.intent.description}
            placeholder="Explain the single reusable behavior and when it should be used."
            onChange={event => patchIntent({ description: event.target.value })}
          />
        </Field>
        <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
          AppraiseJS manages the technical ID, initial version, and discovery metadata when this draft is saved.
        </p>
      </div>
      <Field label="Readable Gherkin sentence">
        <Input
          required
          value={definition.human.signature}
          placeholder="e.g. I send an account notification"
          onChange={event => setDefinition(current => reconcileNamedInputs(current, event.target.value))}
        />
        <p className="text-xs text-muted-foreground">
          Use a different sentence for each published version. Named placeholders such as {'{accountName}'} become
          stable typed inputs.
        </p>
      </Field>
      <div className="space-y-4">
        <div>
          <h3 className="text-sm font-medium text-foreground">Sentence inputs</h3>
          <p className="mt-1 text-xs text-muted-foreground">Add a plain-language description for each named input.</p>
        </div>
        {definition.inputs.map((input, index) => (
          <div key={input.name} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-3">
            <Field label="Input">
              <Input value={input.name} readOnly />
            </Field>
            <Field label="Type">
              <Select
                items={inputTypes.map(type => ({ value: type, label: type }))}
                value={input.type}
                onValueChange={value =>
                  setDefinition(current => updateStepInputType(current, input.name, value as typeof input.type))
                }
              >
                <SelectTrigger aria-label={`Type for ${input.name}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {inputTypes.map(type => (
                    <SelectItem key={type} value={type}>
                      {type}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Description">
              <Input
                required
                value={input.description}
                onChange={event =>
                  patchDefinition({
                    inputs: definition.inputs.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, description: event.target.value } : item,
                    ),
                  })
                }
              />
            </Field>
          </div>
        ))}
        {!definition.inputs.length && (
          <p className="text-sm text-muted-foreground">
            Add named placeholders in the human sentence to define inputs.
          </p>
        )}
      </div>
    </>
  )
}

export function ConnectPhase({
  diagnostics,
  definition,
  generatedContract,
  handlerSource,
  patchDefinition,
  setDefinition,
  setHandlerSource,
}: {
  diagnostics: string[]
  definition: DraftDefinition
  generatedContract: string
  handlerSource: string
  patchDefinition: PatchDefinition
  setDefinition: SetDefinition
  setHandlerSource: Dispatch<SetStateAction<string>>
}) {
  return (
    <>
      <ExecutionSettings definition={definition} patchDefinition={patchDefinition} setDefinition={setDefinition} />
      <details className="rounded-lg border border-border bg-secondary">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary">
          View generated TypeScript contract
        </summary>
        <div className="border-t border-border p-4">
          <CodePanel label="Generated contract" value={generatedContract} />
        </div>
      </details>
      <Field label="User-owned handler source">
        <StepDefinitionCodeEditor
          contractSource={generatedContract}
          diagnostics={diagnostics}
          value={handlerSource}
          onChange={setHandlerSource}
        />
        {diagnostics.length ? (
          <div role="alert" className="space-y-1 rounded-lg border border-danger-border bg-danger-surface p-3">
            <p className="text-xs font-medium text-danger">Appraise compilation diagnostics</p>
            <ul className="list-disc space-y-1 pl-4 text-xs text-danger">
              {diagnostics.map(diagnostic => (
                <li key={diagnostic}>{diagnostic}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Replace the generated placeholder with the reviewed behavior. Metadata regeneration never overwrites this
          source.
        </p>
      </Field>
    </>
  )
}

function ExecutionSettings({
  definition,
  patchDefinition,
  setDefinition,
}: {
  definition: DraftDefinition
  patchDefinition: PatchDefinition
  setDefinition: SetDefinition
}) {
  const runtime = executionRuntime(definition)
  return (
    <details className="group rounded-lg border border-border bg-accent">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 outline-none focus-visible:ring-1 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-accent text-muted-foreground">
            <Settings2 className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">Advanced execution settings</span>
            <span className="block truncate text-xs text-muted-foreground">
              {executionLabels[definition.execution.kind]} · {runtimeLabels[runtime]}
            </span>
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>
      <div className="grid gap-4 border-t border-border px-4 py-4 sm:grid-cols-2">
        <ExecutionSource definition={definition} patchDefinition={patchDefinition} />
        <ExecutionFields definition={definition} setDefinition={setDefinition} />
        <RuntimePicker definition={definition} patchDefinition={patchDefinition} runtime={runtime} />
        <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
          AppraiseJS records the selected run environment as registry metadata. It does not grant code access or require
          a separate capability list.
        </p>
      </div>
    </details>
  )
}

function ExecutionSource({
  definition,
  patchDefinition,
}: {
  definition: DraftDefinition
  patchDefinition: PatchDefinition
}) {
  return (
    <Field label="Implementation source">
      <Select
        items={{
          'reviewed-extension': 'Write custom code',
          operation: 'Reuse an AppraiseJS handler',
          composition: 'Combine published steps',
          unbound: 'Decide later',
        }}
        value={definition.execution.kind}
        onValueChange={kind => patchDefinition({ execution: executionForKind(kind, definition) })}
      >
        <SelectTrigger aria-label="Implementation source">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="reviewed-extension">Write custom code</SelectItem>
          <SelectItem value="operation">Reuse an AppraiseJS handler</SelectItem>
          <SelectItem value="composition">Combine published steps</SelectItem>
          <SelectItem value="unbound">Decide later</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-xs leading-5 text-muted-foreground">
        Custom code is the normal choice. Reuse and composition are for advanced library workflows.
      </p>
    </Field>
  )
}

function executionForKind(kind: string, definition: DraftDefinition): DraftDefinition['execution'] {
  const hash = `sha256:${'0'.repeat(64)}` as const
  switch (kind) {
    case 'operation':
      return { kind, handlerId: definition.identity.id, handlerVersion: definition.identity.version, runtime: 'node' }
    case 'composition':
      return {
        kind,
        steps: [],
      } as DraftDefinition['execution']
    case 'reviewed-extension':
      return {
        kind,
        extensionId: definition.identity.id,
        extensionVersion: definition.identity.version,
        exportName: 'handler',
        sourceHash: hash,
        compiledHash: hash,
        runtime: 'browser',
      }
    default:
      return { kind: 'unbound' }
  }
}

function ExecutionFields({ definition, setDefinition }: { definition: DraftDefinition; setDefinition: SetDefinition }) {
  if (definition.execution.kind === 'operation')
    return <OperationFields definition={definition} setDefinition={setDefinition} />
  if (definition.execution.kind === 'composition')
    return <CompositionFields definition={definition} setDefinition={setDefinition} />
  return null
}

function OperationFields({
  definition,
  setDefinition,
}: {
  definition: Extract<DraftDefinition, { execution: { kind: 'operation' } }> | DraftDefinition
  setDefinition: SetDefinition
}) {
  if (definition.execution.kind !== 'operation') return null
  const update = (field: 'handlerId' | 'handlerVersion', value: string) =>
    setDefinition(current =>
      current.execution.kind === 'operation'
        ? { ...current, execution: { ...current.execution, [field]: value } }
        : current,
    )
  return (
    <>
      <Field label="Handler ID">
        <Input value={definition.execution.handlerId} onChange={event => update('handlerId', event.target.value)} />
      </Field>
      <Field label="Handler version">
        <Input
          value={definition.execution.handlerVersion}
          onChange={event => update('handlerVersion', event.target.value)}
        />
      </Field>
    </>
  )
}

type CompositionSearchResponse = { matches?: ReadyCompositionChildContract[] }

function compositionContractKey(step: ReadyCompositionChildContract['step']): string {
  return `${step.id}@${step.version}#${step.definitionHash}`
}

function selectedCompositionMapping(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if ('input' in value && typeof value.input === 'string') return value.input
  if ('output' in value && typeof value.output === 'string') return `output:${value.output}`
  return undefined
}

function CompositionFields({
  definition,
  setDefinition,
}: {
  definition: DraftDefinition
  setDefinition: SetDefinition
}) {
  const composition = definition.execution.kind === 'composition' ? definition.execution : null
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<ReadyCompositionChildContract[]>([])
  const [contracts, setContracts] = useState<Record<string, ReadyCompositionChildContract>>({})
  const [searchError, setSearchError] = useState('')
  const hydrationAttempts = useRef(new Set<string>())
  useEffect(() => {
    if (!query.trim()) return undefined
    const controller = new AbortController()
    const search = async () => {
      setSearchError('')
      const response = await searchReadyStepDefinitionContractsAction(query)
      if (!response.success) throw new Error(response.error ?? 'Ready Step Definition search is unavailable.')
      if (controller.signal.aborted) return
      const payload = response.data as CompositionSearchResponse
      setMatches(payload.matches ?? [])
    }
    void search().catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      setSearchError(error instanceof Error ? error.message : 'Ready Step Definition search is unavailable.')
    })
    return () => controller.abort()
  }, [query])
  useEffect(() => {
    if (!composition) return
    const missing = composition.steps.filter(child => {
      const key = compositionContractKey(child.step)
      return !contracts[key] && !hydrationAttempts.current.has(key)
    })
    if (!missing.length) return
    for (const child of missing) hydrationAttempts.current.add(compositionContractKey(child.step))
    let cancelled = false
    const hydrate = async () => {
      const responses = await Promise.all(
        missing.map(async child => {
          const response = await searchReadyStepDefinitionContractsAction(child.step.id)
          if (!response.success) return null
          const payload = response.data as CompositionSearchResponse
          return (
            payload.matches?.find(
              match =>
                match.step.id === child.step.id &&
                match.step.version === child.step.version &&
                match.step.definitionHash === child.step.definitionHash,
            ) ?? null
          )
        }),
      )
      if (cancelled) return
      setContracts(current => {
        const next = { ...current }
        for (const contract of responses) {
          if (contract) next[compositionContractKey(contract.step)] = contract
        }
        return next
      })
    }
    void hydrate()
    return () => {
      cancelled = true
    }
  }, [composition, contracts])
  const updateChildren = (children: unknown) =>
    setDefinition(current =>
      current.execution.kind === 'composition'
        ? { ...current, execution: { kind: 'composition', steps: normalizeCompositionChildren(children) } }
        : current,
    )
  if (!composition) return null
  const visibleMatches = query.trim() ? matches : []
  const visibleSearchError = query.trim() ? searchError : ''
  const children = composition.steps
  const addChild = (contract: ReadyCompositionChildContract) => {
    const child = compositionChildFromContract(contract)
    if (children.some(existing => compositionContractKey(existing.step) === compositionContractKey(child.step))) {
      setSearchError('This Step Definition is already in the composition.')
      void rejectReadyStepDefinitionSelectionAction({
        step: { id: child.step.id, version: child.step.version },
        reason: 'overlap',
      })
      return
    }
    setContracts(current => ({ ...current, [compositionContractKey(child.step)]: contract }))
    updateChildren([...children, child])
  }
  const removeChild = (index: number) => updateChildren(children.filter((_, childIndex) => childIndex !== index))
  const moveChild = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= children.length) return
    const next = [...children]
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    updateChildren(next)
  }
  const updateMapping = (index: number, input: string, source: string) => {
    const next = children.map((child, childIndex) =>
      childIndex === index
        ? {
            ...child,
            inputs: {
              ...child.inputs,
              [input]: source.startsWith('output:') ? { output: source.slice(7) } : { input: source },
            },
          }
        : child,
    )
    updateChildren(next)
  }
  return (
    <div className="space-y-3 sm:col-span-2">
      <Field label="Add ready child Step Definition">
        <Input
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="Search the shared ready library"
        />
        {visibleSearchError && (
          <p role="alert" className="text-xs text-destructive">
            {visibleSearchError}
          </p>
        )}
        {!!visibleMatches.length && (
          <div className="mt-2 divide-y rounded-lg border border-border">
            {visibleMatches.map(match => (
              <button
                key={`${match.step.id}@${match.step.version}`}
                type="button"
                className="block w-full px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => addChild(match)}
              >
                <span className="font-medium text-foreground">{match.title}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {match.step.id}@{match.step.version}
                </span>
              </button>
            ))}
          </div>
        )}
      </Field>
      {!children.length && (
        <p className="text-sm text-muted-foreground">Add ready definitions in the exact order they run.</p>
      )}
      {children.map((child, index) => {
        const contract = contracts[compositionContractKey(child.step)]
        const previousOutputs = children
          .slice(0, index)
          .flatMap(previous => contracts[compositionContractKey(previous.step)]?.outputs ?? [])
        return (
          <div
            key={`${child.step.id}@${child.step.version}:${index}`}
            className="space-y-3 rounded-lg border border-border p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-foreground">
                {index + 1}. {contract?.title ?? child.step.id}
              </span>
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="Move child earlier"
                  disabled={index === 0}
                  onClick={() => moveChild(index, -1)}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="Move child later"
                  disabled={index === children.length - 1}
                  onClick={() => moveChild(index, 1)}
                >
                  ↓
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => removeChild(index)}>
                  Remove
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Exact reference: {child.step.id}@{child.step.version} · {child.step.definitionHash}
            </p>
            {contract?.inputs.map(input => {
              const mapping = selectedCompositionMapping(child.inputs[input.name])
              return (
                <Field key={input.name} label={`Map ${input.name}`}>
                  <Select
                    items={[
                      ...definition.inputs.map(parent => ({
                        value: parent.name,
                        label: `Parent input: ${parent.name}`,
                      })),
                      ...previousOutputs.map(output => ({
                        value: `output:${output.name}`,
                        label: `Earlier output: ${output.name}`,
                      })),
                    ]}
                    value={mapping || null}
                    onValueChange={value => updateMapping(index, input.name, value)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Choose a parent input or earlier output" />
                    </SelectTrigger>
                    <SelectContent>
                      {definition.inputs.map(parent => (
                        <SelectItem key={parent.name} value={parent.name}>
                          Parent input: {parent.name}
                        </SelectItem>
                      ))}
                      {previousOutputs.map(output => (
                        <SelectItem key={output.name} value={`output:${output.name}`}>
                          Earlier output: {output.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

function executionRuntime(definition: DraftDefinition): Runtime {
  return definition.execution.kind === 'reviewed-extension' || definition.execution.kind === 'operation'
    ? definition.execution.runtime
    : 'node'
}

function RuntimePicker({
  definition,
  patchDefinition,
  runtime,
}: {
  definition: DraftDefinition
  patchDefinition: PatchDefinition
  runtime: Runtime
}) {
  const setRuntime = (value: string) => {
    if (definition.execution.kind === 'reviewed-extension' || definition.execution.kind === 'operation')
      patchDefinition({ execution: { ...definition.execution, runtime: value as Runtime } })
  }
  return (
    <Field label="Runs in">
      <Select items={runtimeLabels} value={runtime} onValueChange={setRuntime}>
        <SelectTrigger aria-label="Runs in">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(runtimeLabels) as Runtime[]).map(item => (
            <SelectItem key={item} value={item}>
              {runtimeLabels[item]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs leading-5 text-muted-foreground">
        Keep Browser automation for anything that uses the page. The other choices get no page.
      </p>
    </Field>
  )
}

export function VerifyPhase({
  busy,
  conformancePassed,
  diagnostics,
  definition,
  environments,
  exampleName,
  executionKind,
  onCompile,
  setExampleName,
  setDefinition,
  setTryTarget,
  tries,
  tryTarget,
}: {
  busy: boolean
  conformancePassed: boolean
  diagnostics: string[]
  definition: DraftDefinition
  environments: ActionTryEnvironment[]
  exampleName: string
  executionKind: DraftDefinition['execution']['kind']
  onCompile: () => void
  setExampleName: Dispatch<SetStateAction<string>>
  setDefinition: SetDefinition
  setTryTarget: Dispatch<SetStateAction<ActionTryTarget>>
  tries: ActionTry[]
  tryTarget: ActionTryTarget
}) {
  const custom = executionKind === 'reviewed-extension'
  const [invalidExamples, setInvalidExamples] = useState<Set<string>>(() => new Set())
  const checkLabels = custom
    ? { busy: 'Trying it…', ready: 'Try it' }
    : { busy: 'Validating…', ready: 'Validate definition' }
  const usesPage = custom && executionRuntime(definition) === 'browser'
  const blocked = invalidExamples.size > 0 || executionKind === 'unbound' || (usesPage && !tryTarget.environmentId)
  const exampleInputs = definition.agent.examples[0]?.inputs ?? {}
  const setExampleInput = (name: string, value: unknown) =>
    setDefinition(current => ({
      ...current,
      agent: {
        ...current.agent,
        examples: current.agent.examples.map((example, index) =>
          index === 0 ? { ...example, inputs: { ...example.inputs, [name]: value } } : example,
        ),
      },
    }))
  return (
    <div className="space-y-4">
      <Field label="Example name">
        <Input required value={exampleName} onChange={event => setExampleName(event.target.value)} />
      </Field>
      <ExampleFields
        definition={definition}
        exampleInputs={exampleInputs}
        setDefinition={setDefinition}
        setExampleInput={setExampleInput}
        setInvalidExamples={setInvalidExamples}
      />
      {usesPage && <ActionTryTargetFields environments={environments} setTarget={setTryTarget} target={tryTarget} />}
      <Button type="button" onClick={onCompile} disabled={busy || blocked}>
        <Code2 className="size-4" />
        {busy ? checkLabels.busy : checkLabels.ready}
      </Button>
      <Readiness diagnostics={diagnostics} passed={conformancePassed} custom={custom} tries={tries} />
      <ActionTryResults tries={tries} />
    </div>
  )
}

function Readiness({
  custom,
  diagnostics,
  passed,
  tries,
}: {
  custom: boolean
  diagnostics: string[]
  passed: boolean
  tries: ActionTry[]
}) {
  const description = readinessDescription(diagnostics, passed, custom, tries)
  if (passed)
    return (
      <Alert className="border-success-border bg-success-surface text-success [&>svg]:text-success">
        <CheckCircle2 />
        <AlertTitle>{custom ? 'It works' : 'Definition validated'}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
      </Alert>
    )
  const pending = tries.length ? 'The last try failed' : 'Not tried yet'
  return (
    <Alert
      variant={diagnostics.length ? 'destructive' : 'default'}
      className={
        diagnostics.length ? undefined : 'border-warning-border bg-warning-surface text-warning [&>svg]:text-warning'
      }
    >
      <AlertCircle />
      <AlertTitle>{custom ? pending : 'Definition needs validation'}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  )
}

function readinessDescription(diagnostics: string[], conformancePassed: boolean, custom: boolean, tries: ActionTry[]) {
  if (diagnostics.length) return diagnostics.join(' ')
  if (!custom)
    return conformancePassed
      ? 'The saved definition is valid. Review its bindings before publishing. No examples were executed.'
      : 'Validate the saved definition and its bindings before review.'
  if (conformancePassed)
    return 'The code passed its checks and the example passed. Read the code once more before you publish.'
  if (tries.length) return 'See what happened below, then change the code or the example and try it again.'
  return 'Try the action before you publish it.'
}

function ExampleFields({
  definition,
  exampleInputs,
  setDefinition,
  setExampleInput,
  setInvalidExamples,
}: {
  definition: DraftDefinition
  exampleInputs: Record<string, unknown>
  setDefinition: SetDefinition
  setExampleInput: (name: string, value: unknown) => void
  setInvalidExamples: Dispatch<SetStateAction<Set<string>>>
}) {
  const updateValidity = (name: string, valid: boolean) => {
    if (!valid) setDefinition(current => ({ ...current }))
    setInvalidExamples(current => {
      const next = new Set(current)
      if (valid) next.delete(name)
      else next.add(name)
      return next
    })
  }
  return definition.inputs.map(input => (
    <ExampleInputField
      key={`${input.name}:${input.type}`}
      input={input}
      value={exampleInputs[input.name]}
      onChange={value => setExampleInput(input.name, value)}
      onValidityChange={valid => updateValidity(input.name, valid)}
    />
  ))
}

function ExampleInputField({
  input,
  onChange,
  onValidityChange,
  value,
}: {
  input: DraftDefinition['inputs'][number]
  onChange: (value: unknown) => void
  onValidityChange: (valid: boolean) => void
  value: unknown
}) {
  const label = `Example ${input.label || input.name}`
  if (input.type === 'boolean') return <BooleanExampleInput label={label} onChange={onChange} value={value} />
  if (input.type === 'json')
    return <JsonExampleInput label={label} onChange={onChange} onValidityChange={onValidityChange} value={value} />
  return <ScalarExampleInput input={input} label={label} onChange={onChange} value={value} />
}

function BooleanExampleInput({
  label,
  onChange,
  value,
}: {
  label: string
  onChange: (value: unknown) => void
  value: unknown
}) {
  return (
    <Field label={label}>
      <Select
        items={{ true: 'true', false: 'false' }}
        value={String(value)}
        onValueChange={next => onChange(next === 'true')}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="true">true</SelectItem>
          <SelectItem value="false">false</SelectItem>
        </SelectContent>
      </Select>
    </Field>
  )
}

function JsonExampleInput({
  label,
  onChange,
  onValidityChange,
  value,
}: {
  label: string
  onChange: (value: unknown) => void
  onValidityChange: (valid: boolean) => void
  value: unknown
}) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2))
  const [error, setError] = useState('')
  const update = (next: string) => {
    setText(next)
    try {
      onChange(JSON.parse(next))
      setError('')
      onValidityChange(true)
    } catch {
      setError('Enter a valid JSON example before compiling.')
      onValidityChange(false)
    }
  }
  return (
    <Field label={label}>
      <Textarea aria-invalid={Boolean(error)} value={text} onChange={event => update(event.target.value)} />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </Field>
  )
}

function ScalarExampleInput({
  input,
  label,
  onChange,
  value,
}: {
  input: DraftDefinition['inputs'][number]
  label: string
  onChange: (value: unknown) => void
  value: unknown
}) {
  return (
    <Field label={label}>
      <Input
        required={input.required}
        type={input.type === 'number' ? 'number' : 'text'}
        value={typeof value === 'string' || typeof value === 'number' ? value : ''}
        onChange={event => onChange(input.type === 'number' ? Number(event.target.value) : event.target.value)}
      />
    </Field>
  )
}

export function PublishPhase({
  busy,
  conformancePassed,
  definition,
  draft,
  onPrepareReview,
  onPublish,
  preview,
}: {
  busy: boolean
  conformancePassed: boolean
  definition: DraftDefinition
  draft: { id: string; revision: number } | null
  onPrepareReview: () => void
  onPublish: () => void
  preview: unknown
}) {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <CodePanel
          label="Human projection"
          value={`${definition.human.keywordCompatibility.join('/')} ${definition.human.signature}`}
        />
        <CodePanel label="Agent projection" value={JSON.stringify(definition.agent, null, 2)} />
      </div>
      {preview ? (
        <>
          <CodePanel label="Exact publication preview" value={JSON.stringify(preview, null, 2)} />
          <Alert className="border-info-border bg-info-surface text-info [&>svg]:text-info">
            <AlertCircle />
            <AlertTitle>Ready for final confirmation</AlertTitle>
            <AlertDescription>
              Publishing creates immutable version {definition.identity.id}@{definition.identity.version}. Confirm only
              after reviewing the exact preview above.
            </AlertDescription>
          </Alert>
          <Button type="button" onClick={onPublish} disabled={busy}>
            {busy ? 'Publishing immutable version…' : 'Publish immutable version'}
          </Button>
        </>
      ) : (
        <Button type="button" onClick={onPrepareReview} disabled={busy || !draft || !conformancePassed}>
          {busy ? 'Preparing exact preview…' : 'Review exact publication preview'}
        </Button>
      )}
    </div>
  )
}

export function PublishedStepSuccess({
  published,
  heading: Heading = 'h2',
}: {
  published: { id: string; version: string; signature: string }
  heading?: 'h1' | 'h2'
}) {
  return (
    <Card className="border-success-border bg-card shadow-none">
      <CardContent className="space-y-4 p-4">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-success-border bg-success-surface text-success">
            <CheckCircle2 className="size-5" />
          </span>
          <div>
            <Heading className="text-lg font-semibold text-foreground">Reusable step published</Heading>
            <p className="mt-1 text-sm text-muted-foreground">
              The immutable version is ready for human-authored tests and managed validation.
            </p>
          </div>
        </div>
        <dl className="grid gap-3 rounded-lg border border-border bg-secondary p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Step Definition</dt>
            <dd className="mt-1 break-all font-mono text-foreground">
              {published.id}@{published.version}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Human sentence</dt>
            <dd className="mt-1 break-words text-foreground">{published.signature}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button nativeButton={false} render={<Link href="/step-definitions">View in library</Link>} />
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/step-definitions/create">Create another reusable step</Link>}
          />
          <Button
            variant="secondary"
            nativeButton={false}
            render={<Link href="/test-cases">Use in a test scenario</Link>}
          />
        </div>
      </CardContent>
    </Card>
  )
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  const id = useId()
  const [control, ...supporting] = Children.toArray(children)
  const labelledControl = isValidElement(control)
    ? cloneElement(control as ReactElement<{ id?: string }>, { id })
    : control
  return (
    <div className={`space-y-2 ${wide ? 'sm:col-span-2' : ''}`}>
      <Label htmlFor={id}>{label}</Label>
      {labelledControl}
      {supporting}
    </div>
  )
}
function CodePanel({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-secondary p-3 text-xs">
        {value}
      </pre>
    </div>
  )
}
