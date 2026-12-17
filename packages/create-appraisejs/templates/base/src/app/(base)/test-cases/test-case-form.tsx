'use client'
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'

import {
  getConvertedTemplateTestCaseData,
  getFieldErrorMessage,
  getTemplateSelectionOptions,
  templateSelectionFieldValidator,
  type TemplateTestCaseWithSteps,
} from './create-from-template/create-from-template-helpers'
import { InlineTagCreationDialog } from './inline-tag-creation-dialog'
import { InlineTestSuiteCreationDialog } from './inline-test-suite-creation-dialog'
import TestCaseFlow from './test-case-flow'
import type { TagFormSubmitAction } from '@/app/(base)/tags/tag-form-helpers'
import type { TestSuiteFormSubmitAction } from '@/app/(base)/test-suites/test-suite-helpers'
import type { FlowBlock, NodeOrderMap } from '@/types/diagram/diagram'
import type { TestCasePickerRow } from '@/types/test-case-picker'
import type { StepDefinitionOption } from '@/types/step-definition-option'
import {
  type Locator,
  type LocatorGroup,
  type Environment,
  type Module,
  type TestSuite,
  type Tag,
} from '@prisma/client'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  GitBranch,
  Info,
  List,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  Workflow,
} from 'lucide-react'
import { LayoutGroup, LazyMotion, domAnimation, useReducedMotion } from 'motion/react'
import * as motion from 'motion/react-m'
import { useRouter } from 'next/navigation'
import { z } from 'zod'

import ErrorMessage from '@/components/form/error-message'
import { TestScenarioPreview } from '@/components/test-case/test-scenario-preview'
import { flowFromNodeOrder, nodeOrderFromFlow, type AuthoredFlow } from '@/components/diagram/authored-flow-model'
import {
  type FlowInvocationController,
  useFlowInvocationController,
  useMergedStepDefinitionOptions,
} from '@/components/diagram/flow-invocation-controller'
import { useStepInvocationResources } from '@/components/diagram/step-invocation-resources'
import type { StepInvocationResources } from '@/components/diagram/step-invocation-resources'
import {
  buildScenarioPreview,
  buildScenarioSteps,
  getNodesWithMissingMandatoryParams,
  handleTestCaseSaveResponse,
  testCaseQuickTips,
  testCaseSubmitSchema,
  validateScenarioTopology,
} from '@/components/test-case/test-case-form-helpers'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MultiSelect } from '@/components/ui/multi-select'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { testCaseSchema } from '@/constants/form-opts/test-case-form-opts'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import { saveScenarioDraft } from '@/actions/authoring/authoring-actions'
import { authoringHref } from '@/lib/authoring-location'
import type { ActionResponse } from '@/types/form/actionHandler'
import {
  createTestCaseFormState,
  testCaseFormReducer,
  type AuthoringView,
  type TestCaseFormErrors,
} from './test-case-form-reducer'

type DraftEditing = { projectId: string; moduleId?: string; suiteId?: string; record?: { id: string; version: number } }

type TestCaseFormProps = {
  defaultNodesOrder: NodeOrderMap
  stepDefinitions: StepDefinitionOption[]
  editorDefinitions?: StepDefinitionOption[]
  locators: Array<Pick<Locator, 'id' | 'name' | 'locatorGroupId'>>
  locatorGroups: Array<Pick<LocatorGroup, 'id' | 'name' | 'route' | 'moduleId'>>
  environments: Array<Pick<Environment, 'id' | 'name'>>
  testSuites: TestSuite[]
  testCases: TestCasePickerRow[]
  moduleList: Module[]
  tags: Tag[]
  draftEditing?: DraftEditing
  onSubmitAction?: (
    value: z.infer<typeof testCaseSchema>,
    id?: string,
    expectedUpdatedAt?: string,
  ) => Promise<ActionResponse>
  onCreateTestSuiteAction: TestSuiteFormSubmitAction
  onCreateTagAction: TagFormSubmitAction
  id?: string
  defaultTitle?: string
  defaultDescription?: string
  defaultTestSuiteIds?: string[]
  defaultTagIds?: string[]
  templateTestCases?: TemplateTestCaseWithSteps[]
  defaultTemplateTestCaseId?: string
  defaultFlowBlocks?: FlowBlock[]
  returnPath?: string
  expectedUpdatedAt?: string
}

const EMPTY_FLOW_BLOCKS: FlowBlock[] = []

const detailsStepSchema = testCaseSubmitSchema.omit({ steps: true })

type TemplateSelectionResolution =
  | { status: 'skip' }
  | { status: 'invalid'; errors: string[] }
  | { status: 'not-found' }
  | { status: 'unchanged' }
  | {
      status: 'converted'
      templateTestCase: TemplateTestCaseWithSteps
      convertedData: NonNullable<ReturnType<typeof getConvertedTemplateTestCaseData>['convertedData']>
    }
  | { status: 'conversion-error'; error?: string }

function resolveTemplateSelection({
  hasTemplateSelectionStep,
  templateTestCases,
  selectedTemplateId,
  appliedTemplateId,
}: {
  hasTemplateSelectionStep: boolean
  templateTestCases?: TemplateTestCaseWithSteps[]
  selectedTemplateId: string
  appliedTemplateId: string
}): TemplateSelectionResolution {
  if (!hasTemplateSelectionStep || !templateTestCases) {
    return { status: 'skip' }
  }

  const validation = templateSelectionFieldValidator.safeParse(selectedTemplateId)

  if (!validation.success) {
    return { status: 'invalid', errors: validation.error.flatten().formErrors }
  }

  const templateTestCase = templateTestCases.find(option => option.id === selectedTemplateId)

  if (!templateTestCase) {
    return { status: 'not-found' }
  }

  if (selectedTemplateId === appliedTemplateId) {
    return { status: 'unchanged' }
  }

  const { convertedData, error } = getConvertedTemplateTestCaseData(templateTestCase)

  if (!convertedData || error) {
    return { status: 'conversion-error', error: error ?? undefined }
  }

  return { status: 'converted', templateTestCase, convertedData }
}

function isDetailFieldError(fieldErrors: TestCaseFormErrors): boolean {
  return Boolean(fieldErrors.title || fieldErrors.description || fieldErrors.testSuiteIds || fieldErrors.tagIds)
}

function getWizardSteps(hasTemplateSelectionStep: boolean): string[] {
  return hasTemplateSelectionStep
    ? ['Template Selection', 'Scenario details', 'Scenario flow']
    : ['Scenario details', 'Scenario flow']
}

function getWizardStepIndexes(hasTemplateSelectionStep: boolean): {
  detailsStepIndex: number
  flowStepIndex: number
} {
  return {
    detailsStepIndex: hasTemplateSelectionStep ? 1 : 0,
    flowStepIndex: hasTemplateSelectionStep ? 2 : 1,
  }
}

function getInitialWizardStep(
  hasTemplateSelectionStep: boolean,
  defaultTemplateTestCaseId: string | undefined,
  detailsStepIndex: number,
): number {
  if (!hasTemplateSelectionStep) {
    return 0
  }

  return defaultTemplateTestCaseId ? detailsStepIndex : 0
}

function buildTemplatePreviewSteps(templateTestCase: TemplateTestCaseWithSteps | null): string[] {
  return (
    templateTestCase?.steps
      .slice()
      .sort((left, right) => left.order - right.order)
      .slice(0, 3)
      .map(step => step.label) ?? []
  )
}

function getReusableStepCount(templateTestCase: TemplateTestCaseWithSteps | null): number {
  return templateTestCase?.steps.length ?? 0
}

function TestCaseFormFieldError({ id, message }: { id: string; message?: string[] }) {
  return <ErrorMessage id={id} message={message?.[0] || ''} visible={Boolean(message?.[0])} />
}

type WizardProgressProps = {
  selectingTemplate: boolean
  steps: string[]
  currentStep: number
  onStepClick: (stepIndex: number) => void
}

function WizardProgress({ selectingTemplate, steps, currentStep, onStepClick }: WizardProgressProps) {
  const stepLineInset = `${50 / steps.length}%`
  const stepProgressWidth = steps.length > 1 ? `${(currentStep / (steps.length - 1)) * 100}%` : '0%'

  return (
    <div className="mb-2 px-1 pt-1">
      <div className="relative">
        <div
          className="pointer-events-none absolute z-0 h-px -translate-y-1/2 bg-border"
          style={{
            left: stepLineInset,
            right: stepLineInset,
            top: 'calc(100% - 0.375rem)',
          }}
        />
        <div
          className="pointer-events-none absolute z-0 h-px -translate-y-1/2 overflow-hidden"
          style={{
            left: stepLineInset,
            right: stepLineInset,
            top: 'calc(100% - 0.375rem)',
          }}
        >
          <div className="h-full bg-success transition-all duration-200" style={{ width: stepProgressWidth }} />
        </div>
        <div
          className="grid gap-2"
          style={{
            gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
          }}
        >
          {steps.map((step, index) => {
            const isActive = currentStep === index
            const isComplete = currentStep > index

            return (
              <button
                key={step}
                type="button"
                className="app-focus flex flex-col items-center justify-end gap-1 rounded-md px-2 text-center"
                onClick={() => onStepClick(index)}
                disabled={isActive || selectingTemplate}
                aria-current={isActive ? 'step' : undefined}
              >
                <span
                  className={`text-xs font-medium transition-colors sm:text-sm ${
                    isActive ? 'text-selection' : isComplete ? 'text-success' : 'text-muted-foreground'
                  }`}
                >
                  {step}
                </span>
                <span
                  className={`relative z-10 flex size-3 items-center justify-center rounded-full border transition-colors ${
                    isComplete
                      ? 'border-success bg-success-surface text-success'
                      : isActive
                        ? 'border-selection bg-selection-surface ring-2 ring-selection/30'
                        : 'border-border bg-background'
                  }`}
                  aria-hidden
                >
                  {isComplete ? <Check className="size-2" /> : null}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

type FlowPanelProps = {
  className: string
  nodesOrder: NodeOrderMap
  stepDefinitions: StepDefinitionOption[]
  resources: StepInvocationResources
  flowBlocks: FlowBlock[]
  isFlowImmersive: boolean
  authoringView: AuthoringView
  onNodeOrderChange: (nodesOrder: NodeOrderMap) => void
  onFlowBlocksChange: (flowBlocks: FlowBlock[]) => void
  invocationController: FlowInvocationController
  onToggleImmersive: () => void
  onAuthoringViewChange: (view: AuthoringView) => void
}

function FlowPanel({
  className,
  nodesOrder,
  stepDefinitions,
  resources,
  flowBlocks,
  isFlowImmersive,
  authoringView,
  onNodeOrderChange,
  onFlowBlocksChange,
  invocationController,
  onToggleImmersive,
  onAuthoringViewChange,
}: FlowPanelProps) {
  return (
    <LazyMotion features={domAnimation} strict>
      <motion.div
        layout
        layoutId="test-case-flow-panel"
        className={cn(
          'flex min-h-0 w-full flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-none will-change-transform',
          className,
        )}
        transition={{ layout: { duration: 0.3, ease: 'easeInOut' } }}
      >
        <CardHeader className="shrink-0 p-3">
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Workflow className="size-4 text-primary" aria-hidden />
              Test Case Flow
            </CardTitle>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8 shrink-0"
              onClick={onToggleImmersive}
              aria-label={isFlowImmersive ? 'Exit immersive flow editing' : 'Enter immersive flow editing'}
            >
              {isFlowImmersive ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
            </Button>
          </div>
          <Tabs
            value={authoringView}
            onValueChange={value => onAuthoringViewChange(value as AuthoringView)}
            aria-label="Flow authoring view"
            className="mt-2"
          >
            <TabsList>
              <TabsTrigger value="graph" size="compact">
                <GitBranch data-icon="inline-start" aria-hidden />
                Graph
              </TabsTrigger>
              <TabsTrigger value="linear" size="compact">
                <List data-icon="inline-start" aria-hidden />
                Linear
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>
        <CardContent className="flex min-h-0 flex-1 flex-col p-3 pt-0">
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="min-h-0 flex-1">
              <TestCaseFlow
                initialNodesOrder={nodesOrder}
                stepDefinitions={stepDefinitions}
                onNodeOrderChange={onNodeOrderChange}
                resources={resources}
                flowBlocks={flowBlocks}
                layoutRefreshKey={isFlowImmersive}
                onFlowBlocksChange={onFlowBlocksChange}
                invocationController={invocationController}
                view={authoringView}
              />
            </div>
          </div>
        </CardContent>
      </motion.div>
    </LazyMotion>
  )
}

type TemplateSelectionStepProps = {
  templateOptions: ReturnType<typeof getTemplateSelectionOptions>
  selectedTemplateId: string
  selectedTemplateTestCase: TemplateTestCaseWithSteps | null
  selectedReusableStepCount: number
  selectedTemplatePreviewSteps: string[]
  errors: TestCaseFormErrors
  onTemplateChange: (value: string) => void
  onContinue: () => void
}

function TemplateSelectionStep({
  templateOptions,
  selectedTemplateId,
  selectedTemplateTestCase,
  selectedReusableStepCount,
  selectedTemplatePreviewSteps,
  errors,
  onTemplateChange,
  onContinue,
}: TemplateSelectionStepProps) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
        <div className="min-w-0">
          <Card className="app-surface">
            <CardHeader className="p-4">
              <CardTitle className="text-base text-foreground">Template Selection</CardTitle>
              <CardDescription className="text-xs">
                Choose the template that should seed the new test case
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 pt-0">
              <div className="flex flex-col gap-2">
                <Label htmlFor="templateTestCaseId">Case Template</Label>
                <Select items={templateOptions} onValueChange={onTemplateChange} value={selectedTemplateId || null}>
                  <SelectTrigger
                    id="templateTestCaseId"
                    aria-label="Case Template"
                    aria-invalid={Boolean(errors.templateTestCaseId?.length)}
                    aria-describedby="template-test-case-error"
                  >
                    <SelectValue placeholder="Select a template test case" />
                  </SelectTrigger>
                  <SelectContent isEmpty={templateOptions.length === 0}>
                    {templateOptions.map(templateOption => (
                      <SelectItem key={templateOption.value} value={templateOption.value}>
                        {templateOption.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <TestCaseFormFieldError
                  id="template-test-case-error"
                  message={errors.templateTestCaseId?.map(error => getFieldErrorMessage(error))}
                />
              </div>
            </CardContent>
          </Card>
        </div>
        <div className="min-w-0">
          <Card className="app-subtle-surface">
            <CardHeader className="p-4">
              <CardTitle className="text-sm text-foreground">Selected Template</CardTitle>
              <CardDescription className="text-xs">
                Review what will be prefilled before moving into the form
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 p-4 pt-0">
              <SelectedTemplateSummary
                selectedTemplateTestCase={selectedTemplateTestCase}
                selectedReusableStepCount={selectedReusableStepCount}
                selectedTemplatePreviewSteps={selectedTemplatePreviewSteps}
              />
            </CardContent>
          </Card>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Button onClick={onContinue} className="w-fit px-6">
          <span>Continue</span>
          <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}

type SelectedTemplateSummaryProps = {
  selectedTemplateTestCase: TemplateTestCaseWithSteps | null
  selectedReusableStepCount: number
  selectedTemplatePreviewSteps: string[]
}

function SelectedTemplateSummary({
  selectedTemplateTestCase,
  selectedReusableStepCount,
  selectedTemplatePreviewSteps,
}: SelectedTemplateSummaryProps) {
  const hasOverflowPreviewSteps = selectedReusableStepCount > selectedTemplatePreviewSteps.length

  return (
    <>
      <div className="rounded-lg border border-dashed border-border p-4">
        <div className="text-sm font-semibold text-foreground">
          {selectedTemplateTestCase?.name || 'No template selected'}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          {selectedTemplateTestCase?.description ||
            'The selected template will prefill the title, description, and test flow for the next steps.'}
        </p>
      </div>
      <div className="rounded-lg border border-dashed border-border p-4">
        {selectedTemplateTestCase ? (
          <SelectedTemplateDetails
            hasDescription={Boolean(selectedTemplateTestCase.description)}
            hasOverflowPreviewSteps={hasOverflowPreviewSteps}
            selectedReusableStepCount={selectedReusableStepCount}
            selectedTemplatePreviewSteps={selectedTemplatePreviewSteps}
          />
        ) : (
          <NoSelectedTemplateMessage />
        )}
      </div>
    </>
  )
}

type SelectedTemplateDetailsProps = {
  hasDescription: boolean
  hasOverflowPreviewSteps: boolean
  selectedReusableStepCount: number
  selectedTemplatePreviewSteps: string[]
}

function SelectedTemplateDetails({
  hasDescription,
  hasOverflowPreviewSteps,
  selectedReusableStepCount,
  selectedTemplatePreviewSteps,
}: SelectedTemplateDetailsProps) {
  return (
    <div className="flex flex-col gap-3 text-sm text-muted-foreground">
      <div className="flex flex-wrap gap-2">
        <span className="rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground">
          {selectedReusableStepCount} {selectedReusableStepCount === 1 ? 'step' : 'steps'}
        </span>
        <span className="rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground">
          {hasDescription ? 'Description included' : 'No description'}
        </span>
        <span className="rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground">
          Title will be prefilled
        </span>
      </div>
      <p>Continuing will load this template into the details and flow steps so you can edit before saving.</p>
      <TemplatePreviewSteps
        hasOverflowPreviewSteps={hasOverflowPreviewSteps}
        selectedReusableStepCount={selectedReusableStepCount}
        selectedTemplatePreviewSteps={selectedTemplatePreviewSteps}
      />
    </div>
  )
}

type TemplatePreviewStepsProps = {
  hasOverflowPreviewSteps: boolean
  selectedReusableStepCount: number
  selectedTemplatePreviewSteps: string[]
}

function TemplatePreviewSteps({
  hasOverflowPreviewSteps,
  selectedReusableStepCount,
  selectedTemplatePreviewSteps,
}: TemplatePreviewStepsProps) {
  if (selectedTemplatePreviewSteps.length === 0) {
    return null
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium uppercase tracking-wide text-foreground/80">Flow Preview</span>
      <div className="flex flex-wrap gap-2">
        {selectedTemplatePreviewSteps.map(stepLabel => (
          <span key={stepLabel} className="rounded-full bg-muted px-3 py-1 text-xs text-foreground">
            {stepLabel}
          </span>
        ))}
        {hasOverflowPreviewSteps ? (
          <span className="rounded-full bg-muted px-3 py-1 text-xs text-foreground">
            +{selectedReusableStepCount - selectedTemplatePreviewSteps.length} more
          </span>
        ) : null}
      </div>
    </div>
  )
}

function NoSelectedTemplateMessage() {
  return (
    <p className="text-sm text-muted-foreground">
      Select a template to preview what will be prefilled in the next two steps.
    </p>
  )
}

type DetailsStepProps = {
  draftOnly: boolean
  fixedDraftSuite?: boolean
  hasTemplateSelectionStep: boolean
  title: string
  description: string
  availableTestSuites: TestSuite[]
  availableTags: Tag[]
  selectedTestSuites: string[]
  selectedTags: string[]
  errors: TestCaseFormErrors
  onTitleChange: (event: React.ChangeEvent<HTMLInputElement>) => void
  onDescriptionChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => void
  onTestSuiteChange: (selectedTestSuites: string[]) => void
  onTagChange: (selectedTags: string[]) => void
  onBack: () => void
  onContinue: () => void
  onCreateSuiteClick: () => void
  onCreateTagClick: () => void
}

function DetailsStep({
  draftOnly,
  fixedDraftSuite,
  hasTemplateSelectionStep,
  title,
  description,
  availableTestSuites,
  availableTags,
  selectedTestSuites,
  selectedTags,
  errors,
  onTitleChange,
  onDescriptionChange,
  onTestSuiteChange,
  onTagChange,
  onBack,
  onContinue,
  onCreateSuiteClick,
  onCreateTagClick,
}: DetailsStepProps) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]" id="meta">
        <div className="min-w-0">
          <Card className="app-surface">
            <CardHeader className="p-3">
              <CardTitle className="text-sm font-semibold">Test Case Details</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0">
              <div className="mb-4 flex flex-col gap-2">
                <Label htmlFor="title">Title</Label>
                <Input
                  id="title"
                  name="title"
                  value={title}
                  onChange={onTitleChange}
                  required
                  aria-invalid={Boolean(errors.title?.length)}
                  aria-describedby="title-error"
                />
                <TestCaseFormFieldError id="title-error" message={errors.title} />
              </div>
              <div className="mb-4 flex flex-col gap-2">
                <Label htmlFor="description">Description</Label>
                <Textarea
                  id="description"
                  name="description"
                  value={description}
                  onChange={onDescriptionChange}
                  aria-invalid={Boolean(errors.description?.length)}
                  aria-describedby="description-error"
                />
                <TestCaseFormFieldError id="description-error" message={errors.description} />
              </div>
              {!fixedDraftSuite && (
                <TestSuiteSelectionField
                  availableTestSuites={availableTestSuites}
                  selectedTestSuites={selectedTestSuites}
                  errorMessage={errors.testSuiteIds}
                  onChange={onTestSuiteChange}
                  onCreateClick={onCreateSuiteClick}
                />
              )}
              <TagSelectionField
                availableTags={availableTags}
                selectedTags={selectedTags}
                onChange={onTagChange}
                onCreateClick={onCreateTagClick}
              />
            </CardContent>
          </Card>
        </div>
        <QuickTipsPanel />
      </div>
      <div className="flex flex-row flex-wrap items-center justify-start gap-2">
        {hasTemplateSelectionStep ? (
          <Button variant="outline" onClick={onBack} className="w-fit px-6">
            <ArrowLeft className="size-4" />
            <span>Back</span>
          </Button>
        ) : null}
        <Button variant={draftOnly ? 'outline' : 'default'} onClick={onContinue} className="w-fit px-6">
          <span>Continue</span>
          <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}

type TestSuiteSelectionFieldProps = {
  availableTestSuites: TestSuite[]
  selectedTestSuites: string[]
  errorMessage?: string[]
  onChange: (selectedTestSuites: string[]) => void
  onCreateClick: () => void
}

function TestSuiteSelectionField({
  availableTestSuites,
  selectedTestSuites,
  errorMessage,
  onChange,
  onCreateClick,
}: TestSuiteSelectionFieldProps) {
  return (
    <div className="mb-4 flex flex-col gap-2">
      <Label htmlFor="test-suites">Test Suites</Label>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <MultiSelect
            id="test-suites"
            label="Test Suites"
            searchLabel="Search test suites"
            required
            invalid={Boolean(errorMessage?.length)}
            describedBy={errorMessage?.length ? 'test-suites-error' : undefined}
            options={availableTestSuites.map(testSuite => ({
              label: testSuite.name,
              value: testSuite.id,
            }))}
            selected={selectedTestSuites}
            onChange={onChange}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-10 shrink-0"
          aria-label="Create test suite"
          onClick={onCreateClick}
        >
          <Plus className="size-4" />
        </Button>
      </div>
      <TestCaseFormFieldError id="test-suites-error" message={errorMessage} />
    </div>
  )
}

type TagSelectionFieldProps = {
  availableTags: Tag[]
  selectedTags: string[]
  onChange: (selectedTags: string[]) => void
  onCreateClick: () => void
}

function TagSelectionField({ availableTags, selectedTags, onChange, onCreateClick }: TagSelectionFieldProps) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="tags">Filter Tags</Label>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <MultiSelect
            id="tags"
            label="Filter Tags"
            searchLabel="Search filter tags"
            options={availableTags.map(tag => ({
              label: tag.name,
              value: tag.id,
            }))}
            selected={selectedTags}
            onChange={onChange}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-10 shrink-0"
          aria-label="Create filter tag"
          onClick={onCreateClick}
        >
          <Plus className="size-4" />
        </Button>
      </div>
    </div>
  )
}

function QuickTipsPanel() {
  return (
    <details className="app-subtle-surface rounded-lg px-3 py-2">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <Info className="size-4 text-muted-foreground" aria-hidden />
        Quick tips
      </summary>
      <ol className="mt-3 flex list-none flex-col gap-3 border-t border-border pt-3">
        {testCaseQuickTips.map((tip, index) => (
          <li key={tip.title} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
            <span className="flex size-6 items-center justify-center rounded-full bg-info-surface text-info">
              {index + 1}
            </span>
            <span className="flex flex-col gap-1">
              <span className="text-sm font-semibold">{tip.title}</span>
              <span className="text-xs leading-5 text-muted-foreground">{tip.description}</span>
            </span>
          </li>
        ))}
      </ol>
    </details>
  )
}

type FlowStepProps = {
  title: string
  isSaving: boolean
  isFlowImmersive: boolean
  scenarioPreview: string
  errors: TestCaseFormErrors
  flowPanel: React.ReactNode
  immersiveFlowPanel: React.ReactNode
  onBack: () => void
  onSubmit?: () => void
}

function FlowStep({
  title,
  isSaving,
  isFlowImmersive,
  scenarioPreview,
  errors,
  flowPanel,
  immersiveFlowPanel,
  onBack,
  onSubmit,
}: FlowStepProps) {
  return (
    <div className="flex flex-col gap-3">
      {!isFlowImmersive && onSubmit && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{title.trim() || 'Untitled test case'}</p>
            <p role="status" className="text-xs text-muted-foreground">
              {isSaving ? 'Saving test case…' : 'Save when ready'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <TestScenarioPreview title="Test Scenario(Preview)" scenario={scenarioPreview} />
            <Button type="button" variant="outline" size="sm" onClick={onBack} disabled={isSaving}>
              <ArrowLeft className="size-4" aria-hidden />
              Back
            </Button>
            <Button type="button" size="sm" onClick={onSubmit} disabled={isSaving} aria-label="Save test case">
              <Save className="size-4" aria-hidden />
              {isSaving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      )}
      <LazyMotion features={domAnimation} strict>
        <LayoutGroup id="test-case-flow-panel-layout">
          <div className="w-full min-w-0">
            {isFlowImmersive ? (
              <div className="fixed inset-0 z-40 bg-background p-3 sm:p-4">{immersiveFlowPanel}</div>
            ) : (
              flowPanel
            )}
            <TestCaseFormFieldError id="steps-error" message={errors.steps} />
          </div>
        </LayoutGroup>
      </LazyMotion>
    </div>
  )
}

type WizardStepContentProps = {
  details: {
    availableTags: Tag[]
    availableTestSuites: TestSuite[]
    description: string
    selectedTags: string[]
    selectedTestSuites: string[]
    title: string
  }
  flow: {
    isSaving: boolean
    isFlowImmersive: boolean
    flowPanel: React.ReactNode
    immersiveFlowPanel: React.ReactNode
    scenarioPreview: string
  }
  navigation: {
    currentStep: number
    detailsStepIndex: number
    hasTemplateSelectionStep: boolean
  }
  template: {
    options: ReturnType<typeof getTemplateSelectionOptions>
    previewSteps: string[]
    selectedId: string
    selectedTestCase: TemplateTestCaseWithSteps | null
    stepCount: number
  }
  actions: {
    draftOnly: boolean
    fixedDraftSuite: boolean
    goToDetailsStep: () => void
    goToFlowStep: () => void
    handleSubmit: () => void
    onDescriptionChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => void
    onTagChange: (selectedTags: string[]) => void
    onTemplateChange: (value: string) => void
    onTestSuiteChange: (selectedTestSuites: string[]) => void
    onTitleChange: (event: React.ChangeEvent<HTMLInputElement>) => void
    onWizardBack: () => void
    onDetailsBack: () => void
    onCreateSuiteClick: () => void
    onCreateTagClick: () => void
  }
  errors: TestCaseFormErrors
}

function WizardStepContent({ actions, details, errors, flow, navigation, template }: WizardStepContentProps) {
  const { currentStep, detailsStepIndex, hasTemplateSelectionStep } = navigation

  if (hasTemplateSelectionStep && currentStep === 0) {
    return (
      <TemplateSelectionStep
        templateOptions={template.options}
        selectedTemplateId={template.selectedId}
        selectedTemplateTestCase={template.selectedTestCase}
        selectedReusableStepCount={template.stepCount}
        selectedTemplatePreviewSteps={template.previewSteps}
        errors={errors}
        onTemplateChange={actions.onTemplateChange}
        onContinue={actions.goToDetailsStep}
      />
    )
  }

  if (currentStep === detailsStepIndex) {
    return (
      <DetailsStep
        draftOnly={actions.draftOnly}
        fixedDraftSuite={actions.fixedDraftSuite}
        hasTemplateSelectionStep={hasTemplateSelectionStep}
        title={details.title}
        description={details.description}
        availableTestSuites={details.availableTestSuites}
        availableTags={details.availableTags}
        selectedTestSuites={details.selectedTestSuites}
        selectedTags={details.selectedTags}
        errors={errors}
        onTitleChange={actions.onTitleChange}
        onDescriptionChange={actions.onDescriptionChange}
        onTestSuiteChange={actions.onTestSuiteChange}
        onTagChange={actions.onTagChange}
        onBack={actions.onWizardBack}
        onContinue={actions.goToFlowStep}
        onCreateSuiteClick={actions.onCreateSuiteClick}
        onCreateTagClick={actions.onCreateTagClick}
      />
    )
  }

  return (
    <FlowStep
      title={details.title}
      isSaving={flow.isSaving}
      isFlowImmersive={flow.isFlowImmersive}
      scenarioPreview={flow.scenarioPreview}
      errors={errors}
      flowPanel={flow.flowPanel}
      immersiveFlowPanel={flow.immersiveFlowPanel}
      onBack={actions.onDetailsBack}
      onSubmit={actions.draftOnly ? undefined : actions.handleSubmit}
    />
  )
}

function useReusableStepNavigation({
  appliedTemplateId,
  detailsStepIndex,
  dispatch,
  hasTemplateSelectionStep,
  selectedTemplateId,
  templateTestCases,
}: {
  appliedTemplateId: string
  detailsStepIndex: number
  dispatch: React.Dispatch<import('./test-case-form-reducer').TestCaseFormAction>
  hasTemplateSelectionStep: boolean
  selectedTemplateId: string
  templateTestCases?: TemplateTestCaseWithSteps[]
}) {
  return useCallback(async () => {
    const resolution = resolveTemplateSelection({
      hasTemplateSelectionStep,
      templateTestCases,
      selectedTemplateId,
      appliedTemplateId,
    })

    if (resolution.status === 'skip') {
      dispatch({ type: 'setCurrentStep', step: detailsStepIndex })
      return
    }

    if (resolution.status === 'invalid') {
      dispatch({
        type: 'patchErrors',
        updater: current => ({
          ...current,
          templateTestCaseId: resolution.errors,
        }),
      })
      return
    }

    if (resolution.status === 'not-found') {
      dispatch({
        type: 'patchErrors',
        updater: current => ({
          ...current,
          templateTestCaseId: ['Template test case not found'],
        }),
      })
      return
    }

    if (resolution.status === 'conversion-error') {
      toast({
        title: 'Validation Error',
        description: resolution.error || 'Invalid template test case',
        variant: 'destructive',
      })
      return
    }

    if (resolution.status === 'converted') {
      dispatch({
        type: 'applyTemplateConversion',
        payload: {
          title: resolution.templateTestCase.name || '',
          description: resolution.templateTestCase.description || '',
          nodesOrder: resolution.convertedData.nodesOrder,
          flowBlocks: resolution.convertedData.flowBlocks,
          appliedTemplateId: selectedTemplateId,
        },
      })
    } else {
      dispatch({
        type: 'patchErrors',
        updater: current => ({
          ...current,
          templateTestCaseId: undefined,
        }),
      })
    }

    dispatch({ type: 'setCurrentStep', step: detailsStepIndex })
  }, [appliedTemplateId, detailsStepIndex, dispatch, hasTemplateSelectionStep, selectedTemplateId, templateTestCases])
}

function showTestCaseSaveResult(response: ActionResponse, push: (path: string) => void, returnPath: string) {
  if (response.status === 500 || (response.status === 200 && response.success !== false)) {
    handleTestCaseSaveResponse({ response, redirectPath: returnPath, push, toast })
    return
  }
  toast({
    title: 'Error',
    description: response.error ?? response.message ?? 'Could not save the test case. Please try again.',
    variant: 'destructive',
  })
}

function useTestCaseSubmitHandler({
  description,
  detailsStepIndex,
  flowBlocks,
  id,
  nodesOrder,
  onSubmitAction,
  push,
  returnPath,
  expectedUpdatedAt,
  selectedTags,
  selectedTestSuites,
  title,
  dispatch,
}: {
  description: string
  detailsStepIndex: number
  flowBlocks: FlowBlock[]
  id?: string
  nodesOrder: NodeOrderMap
  onSubmitAction: TestCaseFormProps['onSubmitAction']
  push: (path: string) => void
  returnPath: string
  expectedUpdatedAt?: string
  selectedTags: string[]
  selectedTestSuites: string[]
  title: string
  dispatch: React.Dispatch<import('./test-case-form-reducer').TestCaseFormAction>
}) {
  const pendingRef = useRef(false)
  const [isSaving, setIsSaving] = useState(false)
  const handleSubmit = useCallback(async () => {
    if (pendingRef.current || !onSubmitAction) return
    const topologyError = validateScenarioTopology(nodesOrder, flowBlocks)
    if (topologyError) {
      dispatch({ type: 'setErrors', errors: { steps: [topologyError] } })
      return
    }
    const nodesWithMissingParams = getNodesWithMissingMandatoryParams(nodesOrder)

    if (nodesWithMissingParams.length > 0) {
      toast({
        title: 'Validation Error',
        description: `The following nodes have missing mandatory parameters: ${nodesWithMissingParams.join(', ')}. Please fill in all required parameters before saving.`,
        variant: 'destructive',
      })
      return
    }

    const result = testCaseSubmitSchema.safeParse({
      title,
      description,
      testSuiteIds: selectedTestSuites,
      tagIds: selectedTags,
      steps: buildScenarioSteps(nodesOrder),
      flowBlocks,
    })

    if (!result.success) {
      const fieldErrors = result.error.flatten().fieldErrors
      dispatch({ type: 'setErrors', errors: fieldErrors })
      if (isDetailFieldError(fieldErrors)) {
        dispatch({ type: 'setCurrentStep', step: detailsStepIndex })
      }
      return
    }
    dispatch({ type: 'clearErrors' })
    pendingRef.current = true
    setIsSaving(true)
    try {
      const response =
        expectedUpdatedAt === undefined
          ? await onSubmitAction(result.data, id)
          : await onSubmitAction(result.data, id, expectedUpdatedAt)
      showTestCaseSaveResult(response, push, returnPath)
    } catch {
      toast({
        title: 'Error',
        description: 'Could not save the test case. Your changes are still here; try again.',
        variant: 'destructive',
      })
    } finally {
      pendingRef.current = false
      setIsSaving(false)
    }
  }, [
    description,
    detailsStepIndex,
    flowBlocks,
    id,
    nodesOrder,
    onSubmitAction,
    push,
    returnPath,
    expectedUpdatedAt,
    selectedTags,
    selectedTestSuites,
    dispatch,
    title,
  ])
  return { handleSubmit, isSaving }
}

function useFlowStepNavigation({
  description,
  dispatch,
  flowStepIndex,
  selectedTags,
  selectedTestSuites,
  title,
}: {
  description: string
  dispatch: React.Dispatch<import('./test-case-form-reducer').TestCaseFormAction>
  flowStepIndex: number
  selectedTags: string[]
  selectedTestSuites: string[]
  title: string
}) {
  return useCallback(() => {
    const result = detailsStepSchema.safeParse({
      title,
      description,
      testSuiteIds: selectedTestSuites,
      tagIds: selectedTags,
    })

    if (!result.success) {
      const fieldErrors = result.error.flatten().fieldErrors
      dispatch({
        type: 'patchErrors',
        updater: current => ({
          ...current,
          title: fieldErrors.title,
          description: fieldErrors.description,
          testSuiteIds: fieldErrors.testSuiteIds,
          tagIds: fieldErrors.tagIds,
        }),
      })
      return
    }

    dispatch({
      type: 'patchErrors',
      updater: current => ({
        ...current,
        title: undefined,
        description: undefined,
        testSuiteIds: undefined,
        tagIds: undefined,
      }),
    })
    dispatch({ type: 'setCurrentStep', step: flowStepIndex })
  }, [description, dispatch, flowStepIndex, selectedTags, selectedTestSuites, title])
}

function useBodyScrollLock(isLocked: boolean) {
  useEffect(() => {
    if (!isLocked) return
    const { body } = document
    const previousOverflow = body.style.overflow
    body.style.overflow = 'hidden'

    return () => {
      body.style.overflow = previousOverflow
    }
  }, [isLocked])
}

function useWizardStepClick(
  currentStep: number,
  dispatch: React.Dispatch<import('./test-case-form-reducer').TestCaseFormAction>,
) {
  return useCallback(
    (stepIndex: number) => {
      if (stepIndex <= currentStep) {
        dispatch({ type: 'setCurrentStep', step: stepIndex })
      }
    },
    [currentStep, dispatch],
  )
}

const TestCaseForm = ({
  defaultNodesOrder,
  stepDefinitions,
  editorDefinitions = stepDefinitions,
  locators,
  locatorGroups,
  environments,
  testSuites,
  testCases,
  moduleList,
  tags,
  id,
  defaultTitle,
  defaultDescription,
  defaultTestSuiteIds,
  defaultTagIds,
  templateTestCases,
  defaultTemplateTestCaseId,
  defaultFlowBlocks = EMPTY_FLOW_BLOCKS,
  draftEditing,
  onSubmitAction,
  onCreateTestSuiteAction,
  onCreateTagAction,
  returnPath = '/test-cases',
  expectedUpdatedAt,
}: TestCaseFormProps) => {
  const { push } = useRouter()
  const hasTemplateSelectionStep = Array.isArray(templateTestCases)
  const { detailsStepIndex, flowStepIndex } = getWizardStepIndexes(hasTemplateSelectionStep)
  const wizardSteps = getWizardSteps(hasTemplateSelectionStep)
  const templateOptions = getTemplateSelectionOptions(templateTestCases ?? [])

  const [formState, dispatch] = useReducer(
    testCaseFormReducer,
    {
      defaultNodesOrder,
      defaultFlowBlocks,
      defaultTitle,
      defaultDescription,
      testSuites,
      tags,
      defaultTestSuiteIds,
      defaultTagIds,
      defaultTemplateTestCaseId,
      initialWizardStep: getInitialWizardStep(hasTemplateSelectionStep, defaultTemplateTestCaseId, detailsStepIndex),
    },
    createTestCaseFormState,
  )
  const {
    nodesOrder,
    flowBlocks,
    title,
    description,
    availableTestSuites,
    availableTags,
    selectedTestSuites,
    selectedTags,
    selectedTemplateId,
    appliedTemplateId,
    currentStep,
    isCreateSuiteDialogOpen,
    isCreateTagDialogOpen,
    isFlowImmersive,
    authoringView,
    errors,
  } = formState
  const shouldReduceMotion = useReducedMotion()
  const [previousStep, setPreviousStep] = useState(currentStep)
  const stepDirection = currentStep >= previousStep ? 1 : -1

  useEffect(() => {
    setPreviousStep(currentStep)
  }, [currentStep])
  const selectedTemplateTestCase = useMemo(
    () => templateTestCases?.find(templateTestCase => templateTestCase.id === selectedTemplateId) ?? null,
    [selectedTemplateId, templateTestCases],
  )
  const selectedReusableStepCount = useMemo(
    () => getReusableStepCount(selectedTemplateTestCase),
    [selectedTemplateTestCase],
  )
  const selectedTemplatePreviewSteps = useMemo(
    () => buildTemplatePreviewSteps(selectedTemplateTestCase),
    [selectedTemplateTestCase],
  )

  const scenarioPreview = buildScenarioPreview(title, description, nodesOrder)
  const onNodeOrderChange = useCallback(
    (nodesOrder: NodeOrderMap) => {
      dispatch({ type: 'setNodesOrder', nodesOrder })
    },
    [dispatch],
  )
  const flow = useMemo(() => flowFromNodeOrder(nodesOrder), [nodesOrder])
  const invocationDefinitions = useMergedStepDefinitionOptions(stepDefinitions, editorDefinitions)
  const publishFlow = useCallback(
    (next: AuthoredFlow) => onNodeOrderChange(nodeOrderFromFlow(next) as NodeOrderMap),
    [onNodeOrderChange],
  )
  const invocationController = useFlowInvocationController({
    flow,
    definitions: invocationDefinitions,
    readyDefinitions: stepDefinitions,
    publish: publishFlow,
    flowBlocks,
    onFlowBlocksChange: nextFlowBlocks => dispatch({ type: 'setFlowBlocks', flowBlocks: nextFlowBlocks }),
    nodeKind: 'test-case',
  })
  const invocationResources = useStepInvocationResources({ locators, locatorGroups, environments, modules: moduleList })
  const navigateAfterSave = useCallback((path: string) => push(path), [push])

  const onTemplateChange = useCallback(
    (value: string) => {
      dispatch({ type: 'setSelectedTemplateId', templateId: value })
    },
    [dispatch],
  )

  const onTitleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      dispatch({ type: 'setTitle', title: e.target.value })
    },
    [dispatch],
  )

  const onDescriptionChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      dispatch({ type: 'setDescription', description: e.target.value })
    },
    [dispatch],
  )

  const onWizardStepClick = useWizardStepClick(currentStep, dispatch)

  const onToggleFlowImmersive = useCallback(() => {
    dispatch({ type: 'toggleFlowImmersive' })
  }, [dispatch])

  const onTestSuiteChange = useCallback(
    (selectedTestSuites: string[]) => {
      dispatch({ type: 'setSelectedTestSuites', testSuiteIds: selectedTestSuites })
    },
    [dispatch],
  )

  const handleInlineTestSuiteSuccess = useCallback(
    async (createdTestSuite: TestSuite) => {
      dispatch({ type: 'addTestSuite', testSuite: createdTestSuite })
    },
    [dispatch],
  )

  const onTagChange = useCallback(
    (selectedTags: string[]) => {
      dispatch({ type: 'setSelectedTags', tagIds: selectedTags })
    },
    [dispatch],
  )

  const handleInlineTagSuccess = useCallback(
    async (createdTag: Tag) => {
      dispatch({ type: 'addTag', tag: createdTag })
    },
    [dispatch],
  )

  const goToDetailsStep = useReusableStepNavigation({
    appliedTemplateId,
    detailsStepIndex,
    dispatch,
    hasTemplateSelectionStep,
    selectedTemplateId,
    templateTestCases,
  })

  const goToFlowStep = useFlowStepNavigation({
    description,
    dispatch,
    flowStepIndex,
    selectedTags,
    selectedTestSuites,
    title,
  })

  const draftRequestId = useRef<string | undefined>(undefined)
  const draftPendingRef = useRef(false)
  const [isSavingDraft, setIsSavingDraft] = useState(false)
  const [draftError, setDraftError] = useState('')
  const [suiteId] = selectedTestSuites
  const invalidDraftSuite =
    !suiteId || selectedTestSuites.length !== 1 || (draftEditing?.suiteId && draftEditing.suiteId !== suiteId)
  const suiteError = 'Select exactly one intended suite for this draft.'
  async function saveDraft() {
    if (!draftEditing || draftPendingRef.current) return
    if (invalidDraftSuite) {
      setDraftError(suiteError)
      return
    }
    draftPendingRef.current = true
    setIsSavingDraft(true)
    setDraftError('')
    const content = {
      title,
      description,
      tagIds: selectedTags,
      steps: buildScenarioSteps(nodesOrder),
      flowBlocks,
    }
    try {
      const result = await saveScenarioDraft(
        draftEditing.record
          ? {
              kind: 'update',
              projectId: draftEditing.projectId,
              draftId: draftEditing.record.id,
              version: draftEditing.record.version,
              content,
            }
          : {
              kind: 'create',
              projectId: draftEditing.projectId,
              moduleId: draftEditing.moduleId,
              requestId: (draftRequestId.current ??= crypto.randomUUID()),
              suite: { kind: 'existing', id: suiteId },
              content,
            },
      )
      if ('error' in result) setDraftError(result.error)
      else push(authoringHref(draftEditing.projectId, { suite: suiteId }))
    } catch {
      setDraftError('Could not confirm the save. Retry it from this form.')
    } finally {
      draftPendingRef.current = false
      setIsSavingDraft(false)
    }
  }

  const { handleSubmit, isSaving } = useTestCaseSubmitHandler({
    returnPath,
    expectedUpdatedAt,
    description,
    detailsStepIndex,
    dispatch,
    flowBlocks,
    id,
    nodesOrder,
    onSubmitAction,
    push: navigateAfterSave,
    selectedTags,
    selectedTestSuites,
    title,
  })

  useBodyScrollLock(isFlowImmersive)

  const flowPanelProps: Omit<FlowPanelProps, 'className'> = {
    nodesOrder,
    stepDefinitions,
    resources: invocationResources,
    flowBlocks,
    isFlowImmersive,
    authoringView,
    onNodeOrderChange,
    onFlowBlocksChange: flowBlocks => dispatch({ type: 'setFlowBlocks', flowBlocks }),
    invocationController,
    onToggleImmersive: onToggleFlowImmersive,
    onAuthoringViewChange: view => dispatch({ type: 'setAuthoringView', view }),
  }

  const wizardStepContentProps: WizardStepContentProps = {
    details: {
      availableTags,
      availableTestSuites,
      description,
      selectedTags,
      selectedTestSuites,
      title,
    },
    flow: {
      isSaving,
      isFlowImmersive,
      flowPanel: <FlowPanel {...flowPanelProps} className="relative h-[max(22rem,calc(100dvh-12rem))]" />,
      immersiveFlowPanel: <FlowPanel {...flowPanelProps} className="h-full bg-background" />,
      scenarioPreview,
    },
    navigation: {
      currentStep,
      detailsStepIndex,
      hasTemplateSelectionStep,
    },
    template: {
      options: templateOptions,
      previewSteps: selectedTemplatePreviewSteps,
      selectedId: selectedTemplateId,
      selectedTestCase: selectedTemplateTestCase,
      stepCount: selectedReusableStepCount,
    },
    actions: {
      draftOnly: Boolean(draftEditing),
      fixedDraftSuite: Boolean(draftEditing?.suiteId),
      goToDetailsStep,
      goToFlowStep,
      handleSubmit,
      onDescriptionChange,
      onTagChange,
      onTemplateChange,
      onTestSuiteChange,
      onTitleChange,
      onWizardBack: () => dispatch({ type: 'setCurrentStep', step: 0 }),
      onDetailsBack: () => dispatch({ type: 'setCurrentStep', step: detailsStepIndex }),
      onCreateSuiteClick: () => dispatch({ type: 'setIsCreateSuiteDialogOpen', open: true }),
      onCreateTagClick: () => dispatch({ type: 'setIsCreateTagDialogOpen', open: true }),
    },
    errors,
  }

  return (
    <div className="flex flex-col gap-4">
      {draftEditing && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => void saveDraft()} disabled={isSavingDraft}>
            <Save className="size-4" aria-hidden />
            {isSavingDraft ? 'Saving draft…' : 'Save draft'}
          </Button>
          {draftError && (draftError !== suiteError || invalidDraftSuite) && (
            <p role="alert" className="text-sm text-danger">
              {draftError}
            </p>
          )}
        </div>
      )}
      <WizardProgress
        selectingTemplate={hasTemplateSelectionStep && currentStep === 0}
        steps={wizardSteps}
        currentStep={currentStep}
        onStepClick={step => (step === flowStepIndex ? goToFlowStep() : onWizardStepClick(step))}
      />

      <LazyMotion features={domAnimation} strict>
        <motion.div
          key={currentStep}
          data-wizard-step-transition
          initial={shouldReduceMotion ? false : { y: stepDirection * 12 }}
          animate={{ y: 0 }}
          transition={shouldReduceMotion ? { duration: 0 } : { duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
          style={shouldReduceMotion ? undefined : { willChange: 'transform' }}
        >
          <WizardStepContent {...wizardStepContentProps} />
        </motion.div>
      </LazyMotion>

      <InlineTestSuiteCreationDialog
        open={isCreateSuiteDialogOpen}
        onOpenChange={open => dispatch({ type: 'setIsCreateSuiteDialogOpen', open })}
        onSubmitAction={onCreateTestSuiteAction}
        onSuccess={handleInlineTestSuiteSuccess}
        testCases={testCases}
        moduleList={
          draftEditing?.moduleId ? moduleList.filter(module => module.id === draftEditing.moduleId) : moduleList
        }
        tags={availableTags}
      />
      <InlineTagCreationDialog
        open={isCreateTagDialogOpen}
        onOpenChange={open => dispatch({ type: 'setIsCreateTagDialogOpen', open })}
        onSubmitAction={onCreateTagAction}
        onSuccess={handleInlineTagSuccess}
      />
    </div>
  )
}

export default TestCaseForm
