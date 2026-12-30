'use client'
import React, { useCallback, useMemo, useRef, useState } from 'react'

import TemplateTestCaseFlow from './template-test-case-flow'
import type { FlowBlock, TemplateTestCaseNodeOrderMap } from '@/types/diagram/diagram'
import type { StepDefinitionOption } from '@/types/step-definition-option'
import { type Locator, type LocatorGroup, type Environment, type Module } from '@prisma/client'
import { useRouter } from 'next/navigation'
import { Save } from 'lucide-react'
import { z } from 'zod'

import ErrorMessage from '@/components/form/error-message'
import { UnsavedChangesGuard, useHasChanged } from '@/components/form/unsaved-changes-guard'
import { TestScenarioPreview } from '@/components/test-case/test-scenario-preview'
import { flowFromNodeOrder, nodeOrderFromFlow, type AuthoredFlow } from '@/components/diagram/authored-flow-model'
import {
  useFlowInvocationController,
  useMergedStepDefinitionOptions,
} from '@/components/diagram/flow-invocation-controller'
import { useStepInvocationResources } from '@/components/diagram/step-invocation-resources'
import {
  buildScenarioPreview,
  buildScenarioSteps,
  handleTestCaseSaveResponse,
  templateTestCaseSubmitSchema,
  validateScenarioTopology,
} from '@/components/test-case/test-case-form-helpers'
import { Button } from '@/components/ui/button'
import { locatorStepNames } from '@/lib/locator-step-text'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { templateTestCaseSchema } from '@/constants/form-opts/template-test-case-form-opts'
import { toast } from '@/hooks/use-toast'
import type { ActionResponse } from '@/types/form/actionHandler'

function TemplateTestCaseFormFieldError({ message }: { message?: string[] }) {
  return <ErrorMessage message={message?.[0] || ''} visible={!!message} />
}

type TemplateTestCaseFormProps = {
  defaultNodesOrder: TemplateTestCaseNodeOrderMap
  stepDefinitions: StepDefinitionOption[]
  editorDefinitions?: StepDefinitionOption[]
  locators: Array<Pick<Locator, 'id' | 'name' | 'locatorGroupId'>>
  locatorGroups: Array<Pick<LocatorGroup, 'id' | 'name' | 'route' | 'moduleId'>>
  environments: Array<Pick<Environment, 'id' | 'name'>>
  modules: Array<Pick<Module, 'id' | 'name' | 'parentId'>>
  onSubmitAction: (
    value: z.infer<typeof templateTestCaseSchema>,
    id?: string,
    expectedUpdatedAt?: string,
  ) => Promise<ActionResponse>
  id?: string
  defaultTitle?: string
  defaultDescription?: string
  defaultValueInput?: boolean
  defaultFlowBlocks?: FlowBlock[]
  returnPath?: string
  expectedUpdatedAt?: string
}

const EMPTY_FLOW_BLOCKS: FlowBlock[] = []

type TemplateFormStateOptions = Pick<
  TemplateTestCaseFormProps,
  | 'defaultNodesOrder'
  | 'defaultFlowBlocks'
  | 'defaultTitle'
  | 'defaultDescription'
  | 'onSubmitAction'
  | 'id'
  | 'expectedUpdatedAt'
> & {
  push: (path: string) => void
  returnPath: string
}

function useTemplateTestCaseFormState({
  defaultNodesOrder,
  defaultFlowBlocks = EMPTY_FLOW_BLOCKS,
  defaultTitle,
  defaultDescription,
  onSubmitAction,
  id,
  push,
  returnPath,
  expectedUpdatedAt,
}: TemplateFormStateOptions) {
  const [nodesOrder, setNodesOrder] = useState<TemplateTestCaseNodeOrderMap>(defaultNodesOrder)
  const [flowBlocks, setFlowBlocks] = useState<FlowBlock[]>(defaultFlowBlocks)
  const [authoringView, setAuthoringView] = useState<'graph' | 'linear'>('graph')
  const [title, setTitle] = useState(defaultTitle || '')
  const [description, setDescription] = useState(defaultDescription || '')
  const [errors, setErrors] = useState<{
    title?: string[]
    description?: string[]
    steps?: string[]
  }>({})
  const pendingRef = useRef(false)
  const [isSaving, setIsSaving] = useState(false)
  const handleSubmit = useCallback(async () => {
    if (pendingRef.current) return
    const topologyError = validateScenarioTopology(nodesOrder, flowBlocks)
    if (topologyError) {
      setErrors({ steps: [topologyError] })
      return
    }
    const result = templateTestCaseSubmitSchema.safeParse({
      title,
      description,
      steps: buildScenarioSteps(nodesOrder),
      flowBlocks,
    })
    if (!result.success) {
      setErrors(result.error.flatten().fieldErrors)
      return
    }
    setErrors({})
    pendingRef.current = true
    setIsSaving(true)
    try {
      const response =
        expectedUpdatedAt === undefined
          ? await onSubmitAction(result.data, id)
          : await onSubmitAction(result.data, id, expectedUpdatedAt)
      if (response.status === 200 || response.status === 500)
        handleTestCaseSaveResponse({ response, redirectPath: returnPath, push, toast })
      else
        toast({
          title: 'Could not save scenario template',
          description: response.error ?? response.message ?? 'Reload this editor and try again.',
          variant: 'destructive',
        })
    } catch {
      toast({
        title: 'Could not save scenario template',
        description: 'Your changes are still here; try again.',
        variant: 'destructive',
      })
    } finally {
      pendingRef.current = false
      setIsSaving(false)
    }
  }, [description, expectedUpdatedAt, flowBlocks, id, nodesOrder, onSubmitAction, push, returnPath, title])

  return {
    nodesOrder,
    setNodesOrder,
    flowBlocks,
    setFlowBlocks,
    authoringView,
    setAuthoringView,
    title,
    setTitle,
    description,
    setDescription,
    errors,
    handleSubmit,
    isSaving,
  }
}

function TemplateTestCaseMetadata({
  title,
  description,
  errors,
  onTitleChange,
  onDescriptionChange,
  nodesOrder,
  locatorNames,
}: {
  title: string
  description: string
  errors: { title?: string[]; description?: string[] }
  onTitleChange: (title: string) => void
  onDescriptionChange: (description: string) => void
  nodesOrder: TemplateTestCaseNodeOrderMap
  locatorNames: ReadonlyMap<string, string>
}) {
  const scenarioPreview = buildScenarioPreview(title, description, nodesOrder, locatorNames)
  return (
    <section className="app-surface min-w-0 space-y-4 p-4" id="meta" aria-labelledby="template-details-heading">
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="template-details-heading" className="text-base font-semibold text-foreground">
            Scenario template details
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">Name this template before adding its steps.</p>
        </div>
        <div className="shrink-0">
          <TestScenarioPreview title="Test Scenario(Preview)" scenario={scenarioPreview} />
        </div>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor="title">Title</Label>
          <Input id="title" name="title" value={title} onChange={event => onTitleChange(event.target.value)} />
          <TemplateTestCaseFormFieldError message={errors.title} />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor="description">Description</Label>
          <Textarea
            id="description"
            name="description"
            value={description}
            onChange={event => onDescriptionChange(event.target.value)}
          />
          <TemplateTestCaseFormFieldError message={errors.description} />
        </div>
      </div>
    </section>
  )
}

function FlowAuthoringViewToggle({
  view,
  onChange,
}: {
  view: 'graph' | 'linear'
  onChange: (view: 'graph' | 'linear') => void
}) {
  return (
    <div
      className="flex h-9 w-fit items-center rounded-full border border-border bg-accent p-1 shadow-none"
      role="group"
      aria-label="Flow authoring view"
    >
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={`h-7 rounded-full border px-3 text-xs transition-[color,background-color,border-color,box-shadow] ${
          view === 'graph'
            ? 'border-selection-border bg-selection-surface text-selection shadow-none hover:bg-selection-surface'
            : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
        }`}
        aria-pressed={view === 'graph'}
        onClick={() => onChange('graph')}
      >
        Graph
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={`h-7 rounded-full border px-3 text-xs transition-[color,background-color,border-color,box-shadow] ${
          view === 'linear'
            ? 'border-selection-border bg-selection-surface text-selection shadow-none hover:bg-selection-surface'
            : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
        }`}
        aria-pressed={view === 'linear'}
        onClick={() => onChange('linear')}
      >
        Linear
      </Button>
    </div>
  )
}

const TemplateTestCaseForm = ({
  defaultNodesOrder,
  stepDefinitions,
  editorDefinitions = stepDefinitions,
  locators,
  locatorGroups,
  environments,
  modules,
  id,
  defaultTitle,
  defaultDescription,
  defaultValueInput = false,
  defaultFlowBlocks = EMPTY_FLOW_BLOCKS,
  onSubmitAction,
  returnPath = '/template-test-cases',
  expectedUpdatedAt,
}: TemplateTestCaseFormProps) => {
  const { push } = useRouter()
  const form = useTemplateTestCaseFormState({
    defaultNodesOrder,
    defaultFlowBlocks,
    defaultTitle,
    defaultDescription,
    onSubmitAction,
    id,
    push,
    returnPath,
    expectedUpdatedAt,
  })
  const { nodesOrder, setNodesOrder } = form
  const unsaved = useHasChanged({
    title: form.title,
    description: form.description,
    steps: buildScenarioSteps(nodesOrder),
    flowBlocks: form.flowBlocks,
  })
  const flow = useMemo(() => flowFromNodeOrder(nodesOrder), [nodesOrder])
  const invocationDefinitions = useMergedStepDefinitionOptions(stepDefinitions, editorDefinitions)
  const publishFlow = useCallback(
    (next: AuthoredFlow) => setNodesOrder(nodeOrderFromFlow(next) as TemplateTestCaseNodeOrderMap),
    [setNodesOrder],
  )
  const invocationController = useFlowInvocationController({
    flow,
    definitions: invocationDefinitions,
    readyDefinitions: stepDefinitions,
    publish: publishFlow,
    flowBlocks: form.flowBlocks,
    onFlowBlocksChange: form.setFlowBlocks,
    nodeKind: 'template-test-case',
  })
  const invocationResources = useStepInvocationResources({ locators, locatorGroups, environments, modules })
  const locatorNames = useMemo(() => locatorStepNames(locators, locatorGroups), [locatorGroups, locators])

  return (
    <div className="flex flex-col gap-4">
      <UnsavedChangesGuard unsaved={unsaved} />
      <TemplateTestCaseMetadata
        title={form.title}
        description={form.description}
        errors={form.errors}
        onTitleChange={form.setTitle}
        onDescriptionChange={form.setDescription}
        nodesOrder={form.nodesOrder}
        locatorNames={locatorNames}
      />
      <div className="flex h-[clamp(22rem,60dvh,48rem)] min-w-0 flex-col gap-2">
        <FlowAuthoringViewToggle view={form.authoringView} onChange={form.setAuthoringView} />
        <TemplateTestCaseFlow
          initialNodesOrder={form.nodesOrder}
          stepDefinitions={stepDefinitions}
          onNodeOrderChange={form.setNodesOrder}
          resources={invocationResources}
          defaultValueInput={defaultValueInput}
          flowBlocks={form.flowBlocks}
          onFlowBlocksChange={form.setFlowBlocks}
          invocationController={invocationController}
          view={form.authoringView}
        />
      </div>
      <TemplateTestCaseFormFieldError message={form.errors.steps} />
      <div className="flex flex-col gap-2">
        <Button onClick={form.handleSubmit} disabled={form.isSaving} className="w-fit px-6">
          <Save className="size-4" aria-hidden />
          <span>{form.isSaving ? 'Saving…' : 'Save'}</span>
        </Button>
      </div>
    </div>
  )
}

export default TemplateTestCaseForm
