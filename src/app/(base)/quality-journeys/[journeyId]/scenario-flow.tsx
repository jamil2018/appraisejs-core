'use client'

import { ArrowUpRight, Braces, Layers3 } from 'lucide-react'
import { useId, useRef, useState } from 'react'

import { ActionInvocationSummary } from '@/components/diagram/action-invocation-summary'
import type { DisplayedInvocation } from '@/lib/action-invocation-display'
import { Button } from '@/components/ui/button'

import dynamic from 'next/dynamic'
import type { ScenarioFlowNode } from './scenario-flow-canvas'
import { scenarioOperationIcon, scenarioStepIcon } from './scenario-flow-icons'

const ScenarioFlowCanvas = dynamic(() => import('./scenario-flow-canvas').then(module => module.ScenarioFlowCanvas), {
  ssr: false,
  loading: () => (
    <div className="min-h-48" role="status">
      Loading scenario diagram…
    </div>
  ),
})

export type ScenarioFlowStep = { id: string; action: string; expected?: string; missingIntent?: boolean }
export type ScenarioOperation = {
  stepId: string
  action?: DisplayedInvocation | null
  frozen?: boolean
  operationId: string
  version?: string
  title: string
  description?: string
  signature?: Array<{ name: string; type: string; optional?: boolean }>
  inputs: Array<{ name: string; type: string; value: string; source?: 'Test data' | 'Locator' }>
}

type ScenarioFlowProps = {
  steps: ScenarioFlowStep[]
  operations?: ScenarioOperation[]
}

function operationTarget(operation: ScenarioOperation) {
  return operation.inputs.find(input => input.source === 'Locator')?.value
}

function OperationInspector({
  operation,
  index,
  sourceStep,
  onShowStep,
}: {
  operation: ScenarioOperation
  index: number
  sourceStep?: ScenarioFlowStep
  onShowStep: () => void
}) {
  const signature = (operation.signature ?? operation.inputs)
    .map(input => `${input.name}${'optional' in input && input.optional ? '?' : ''}: ${input.type}`)
    .join(', ')

  return (
    <>
      <p className="text-xs font-medium text-muted-foreground">Operation {index + 1}</p>
      <h4 className="mt-1 break-words text-base font-semibold">{operation.title}</h4>
      {sourceStep && (
        <Button
          className="mt-1 h-auto max-w-full justify-start whitespace-normal px-0 text-left"
          onClick={onShowStep}
          size="sm"
          variant="link"
        >
          <Layers3 aria-hidden="true" />
          <span className="min-w-0 break-words">{sourceStep.action}</span>
        </Button>
      )}
      <ActionInvocationSummary action={operation.action ?? null} frozen={operation.frozen} />
      {operation.description && <p className="mt-2 text-sm text-muted-foreground">{operation.description}</p>}
      <div className="mt-4 rounded-lg border border-border/35 bg-muted/30 p-3">
        <p className="mb-1 text-xs font-medium text-muted-foreground">Operation signature</p>
        <code className="block break-all text-xs leading-relaxed">
          {operation.operationId}({signature})
        </code>
        {operation.version && <p className="mt-1 text-xs text-muted-foreground">Frozen version {operation.version}</p>}
      </div>
      {operation.inputs.length > 0 ? (
        <div className="mt-4">
          <p className="text-xs font-medium text-muted-foreground">Prepared arguments</p>
          <dl aria-label="Prepared arguments" className="divide-y divide-border/35">
            {operation.inputs.map(input => (
              <div
                className="grid gap-1 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] sm:gap-3"
                key={`${input.source ?? 'Parameter'}:${input.name}`}
              >
                <dt className="min-w-0 break-words">
                  {input.name}
                  <span className="ml-2 text-xs text-muted-foreground">{input.source ?? input.type}</span>
                </dt>
                <dd className="min-w-0 break-all font-mono text-xs sm:self-center">{input.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">No arguments were recorded for this operation.</p>
      )}
    </>
  )
}

type IndexedOperation = { operation: ScenarioOperation; index: number }

function StepInspector({
  step,
  index,
  operations,
  onInspect,
}: {
  step: ScenarioFlowStep
  index: number
  operations: IndexedOperation[]
  onInspect: (index: number) => void
}) {
  return (
    <>
      <p className="text-xs font-medium text-muted-foreground">Step {index + 1}</p>
      <h4 className="mt-1 break-words text-sm font-semibold">{step.action}</h4>
      {step.expected && (
        <p className="mt-1 break-words text-sm text-muted-foreground">Expected outcome · {step.expected}</p>
      )}
      {step.missingIntent && (
        <p className="mt-1 text-sm text-muted-foreground">
          The original scenario wording is unavailable for this step.
        </p>
      )}
      {operations.length > 0 && (
        <ol
          aria-label={`Operations for ${step.action}`}
          className="mt-3 divide-y divide-border/35 rounded-lg border border-border/35 bg-muted/25"
        >
          {operations.map(({ operation, index }) => (
            <li key={index} className="p-2">
              <ActionInvocationSummary action={operation.action ?? null} frozen={operation.frozen} />
              <button
                className="app-focus flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/70"
                onClick={() => onInspect(index)}
                type="button"
              >
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{index + 1}</span>
                <span className="min-w-0 flex-1 break-words">
                  {operation.title}
                  {operationTarget(operation) && (
                    <span className="block text-xs text-muted-foreground">{operationTarget(operation)}</span>
                  )}
                </span>
                <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

function DetailedOperationDetails({
  operation,
  index,
  sourceStep,
  onShowStep,
}: {
  operation?: ScenarioOperation
  index: number
  sourceStep?: ScenarioFlowStep
  onShowStep: () => void
}) {
  if (!operation) {
    return (
      <p className="rounded-xl border border-border/35 bg-muted/30 p-4 text-sm text-muted-foreground">
        Executable operations, parameters, and values are assigned during automation preparation after scenario
        approval.
      </p>
    )
  }
  return (
    <section aria-label="Operation inspector" className="rounded-xl border border-border/35 bg-muted/25 p-3 sm:p-4">
      <OperationInspector index={index} onShowStep={onShowStep} operation={operation} sourceStep={sourceStep} />
    </section>
  )
}

function SemanticStepDetails({
  steps,
  stepIndex,
  operations,
  expanded,
  onToggle,
  onInspect,
}: {
  steps: ScenarioFlowStep[]
  stepIndex: number
  operations: IndexedOperation[]
  expanded: boolean
  onToggle: () => void
  onInspect: (index: number) => void
}) {
  const step = steps[stepIndex]
  if (!step) return <p className="text-sm text-muted-foreground">No planned steps are recorded.</p>
  return (
    <>
      {steps.length > 1 && (
        <Button onClick={onToggle} size="sm" variant="outline">
          {expanded ? 'Show selected step' : 'Show all step details'}
        </Button>
      )}
      <section
        aria-label="Step inspector"
        className="divide-y divide-border/35 rounded-xl border border-border/35 bg-muted/25"
      >
        {(expanded ? steps : [step]).map((item, position) => (
          <div className="p-3 sm:p-4" key={item.id}>
            <StepInspector
              index={expanded ? position : stepIndex}
              onInspect={onInspect}
              operations={operations.filter(({ operation }) => operation.stepId === item.id)}
              step={item}
            />
          </div>
        ))}
        {operations.length === 0 && (
          <p className="p-3 text-xs text-muted-foreground sm:px-4">
            Executable operations, parameters, and values are assigned during automation preparation after scenario
            approval.
          </p>
        )}
      </section>
    </>
  )
}

function scenarioFlowNodes(
  steps: ScenarioFlowStep[],
  operations: ScenarioOperation[],
  detailed: boolean,
): ScenarioFlowNode[] {
  return detailed
    ? operations.map(item => ({
        title: item.action?.id ?? item.title,
        subtitle: operationTarget(item) ?? steps.find(step => step.id === item.stepId)?.action,
        kind: scenarioOperationIcon(item.operationId),
      }))
    : steps.map(item => {
        const matches = operations.filter(operation => operation.stepId === item.id)
        const count = matches.length
        return {
          title: item.action,
          subtitle:
            matches
              .map(op => op.action?.id)
              .filter(Boolean)
              .join(' → ') || (count === 0 ? undefined : `${count} ${count === 1 ? 'operation' : 'operations'}`),
          kind: scenarioStepIcon(item.action),
        }
      })
}

export function ScenarioFlow({ steps, operations = [] }: ScenarioFlowProps) {
  const detailsId = useId()
  const semanticButton = useRef<HTMLButtonElement>(null)
  const detailedButton = useRef<HTMLButtonElement>(null)
  const [layer, setLayer] = useState<'semantic' | 'detailed'>('semantic')
  const [stepIndex, setStepIndex] = useState(0)
  const [operationIndex, setOperationIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const step = steps[stepIndex]
  const operation = operations[operationIndex]
  const sourceStepIndex = operation ? steps.findIndex(item => item.id === operation.stepId) : -1
  const detailed = layer === 'detailed'
  const indexedOperations = operations.map((operation, index) => ({ operation, index }))

  function showDetailed(index: number) {
    setOperationIndex(index)
    setLayer('detailed')
    detailedButton.current?.focus()
  }

  function showSemantic(index: number) {
    setStepIndex(index)
    setLayer('semantic')
    semanticButton.current?.focus()
  }

  const items = scenarioFlowNodes(steps, operations, detailed)
  const graph = detailed
    ? {
        label: 'Detailed operation graph',
        noun: 'prepared operation',
        onSelect: setOperationIndex,
        selectedIndex: operationIndex,
      }
    : {
        label: 'Semantic step graph',
        noun: 'planned step',
        onSelect: setStepIndex,
        selectedIndex: stepIndex,
      }

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          aria-label="Graph layer"
          className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-border/35 bg-muted/30 p-0.5"
          role="group"
        >
          <Button
            aria-controls={detailsId}
            aria-pressed={!detailed}
            onClick={() => showSemantic(stepIndex)}
            ref={semanticButton}
            size="sm"
            variant={detailed ? 'ghost' : 'secondary'}
          >
            <Layers3 aria-hidden="true" /> Semantic
          </Button>
          <Button
            aria-controls={detailsId}
            aria-pressed={detailed}
            onClick={() => {
              if (detailed) return
              const index = operations.findIndex(item => item.stepId === step?.id)
              showDetailed(Math.max(index, 0))
            }}
            ref={detailedButton}
            size="sm"
            variant={detailed ? 'secondary' : 'ghost'}
          >
            <Braces aria-hidden="true" /> Detailed
          </Button>
        </div>
        {items.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {`${items.length} ${graph.noun}${items.length === 1 ? '' : 's'}`}
          </p>
        )}
      </div>
      {items.length > 0 && (
        <ScenarioFlowCanvas
          items={items}
          key={layer}
          label={graph.label}
          onSelect={graph.onSelect}
          selectedIndex={graph.selectedIndex}
        />
      )}
      <div className="space-y-3" id={detailsId}>
        {detailed ? (
          <DetailedOperationDetails
            operation={operation}
            index={operationIndex}
            sourceStep={steps[sourceStepIndex]}
            onShowStep={() => showSemantic(sourceStepIndex)}
          />
        ) : (
          <SemanticStepDetails
            steps={steps}
            stepIndex={stepIndex}
            operations={indexedOperations}
            expanded={expanded}
            onToggle={() => setExpanded(!expanded)}
            onInspect={showDetailed}
          />
        )}
      </div>
    </div>
  )
}
