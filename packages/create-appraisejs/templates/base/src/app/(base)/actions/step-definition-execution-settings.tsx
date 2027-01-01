'use client'

import { ChevronRight, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import {
  rejectReadyStepDefinitionSelectionAction,
  searchReadyStepDefinitionContractsAction,
} from '@/actions/step-definition/step-definition-actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  compositionChildFromContract,
  normalizeCompositionChildren,
  type ReadyCompositionChildContract,
} from '@/lib/step-definition/composition-authoring'
import { ActionField as Field } from './action-field'
import type { DraftDefinition, PatchDefinition, SetDefinition } from '@/lib/step-definition/action-draft-definition'

type Runtime = 'browser' | 'api' | 'node' | 'database'

const executionLabels: Record<DraftDefinition['execution']['kind'], string> = {
  'native-operation': 'Reviewed native Action',
  'reviewed-extension': 'Your own code',
  operation: 'Existing AppraiseJS handler',
  composition: 'Combine published actions',
  unbound: 'Decide later',
}
const runtimeLabels: Record<Runtime, string> = {
  browser: 'Browser automation',
  api: 'API service',
  node: 'Node.js',
  database: 'Database worker',
}

export function ExecutionSettings({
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
            <span className="block text-sm font-medium text-foreground">Advanced settings</span>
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
        {!(definition.execution.kind === 'reviewed-extension' && definition.outputs.length > 0) && (
          <RuntimePicker definition={definition} patchDefinition={patchDefinition} />
        )}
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
    <Field label="What runs">
      <Select
        items={executionLabels}
        value={definition.execution.kind}
        onValueChange={kind => patchDefinition({ execution: executionForKind(kind, definition) })}
      >
        <SelectTrigger aria-label="What runs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="reviewed-extension">{executionLabels['reviewed-extension']}</SelectItem>
          <SelectItem value="operation">{executionLabels.operation}</SelectItem>
          <SelectItem value="composition">Combine published actions</SelectItem>
          <SelectItem value="unbound">Decide later</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-xs leading-5 text-muted-foreground">
        Most actions run your own code. The other choices reuse something that already exists.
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
      if (!response.success) throw new Error(response.error ?? 'Action search is unavailable.')
      if (controller.signal.aborted) return
      const payload = response.data as CompositionSearchResponse
      setMatches(payload.matches ?? [])
    }
    void search().catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      setSearchError(error instanceof Error ? error.message : 'Action search is unavailable.')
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
      setSearchError('This action is already in the list.')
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
      <Field label="Add a published action">
        <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search published actions" />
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
        <p className="text-sm text-muted-foreground">Add published actions in the order they run.</p>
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
                  aria-label="Move action earlier"
                  disabled={index === 0}
                  onClick={() => moveChild(index, -1)}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="Move action later"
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
  return definition.execution.kind === 'reviewed-extension' ||
    definition.execution.kind === 'operation' ||
    definition.execution.kind === 'native-operation'
    ? definition.execution.runtime
    : 'node'
}

export function RuntimePicker({
  definition,
  patchDefinition,
}: {
  definition: DraftDefinition
  patchDefinition: PatchDefinition
}) {
  const runtime = executionRuntime(definition)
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
        Use Node.js for a function that only needs its inputs. Browser automation opens a page first.
      </p>
    </Field>
  )
}
