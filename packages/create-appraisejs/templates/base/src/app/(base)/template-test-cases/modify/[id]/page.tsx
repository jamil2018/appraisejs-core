import {
  Locator,
  LocatorGroup,
  Environment,
  Module,
  TemplateTestCase,
  TemplateTestCaseStep,
  TemplateTestCaseStepParameter,
  TemplateTestCaseFlowBlock,
  TemplateTestCaseFlowBlockNode,
} from '@prisma/client'
import React from 'react'
import TemplateTestCaseForm from '../../template-test-case-form'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import PageHeader from '@/components/typography/page-header'
import {
  listReadyStepDefinitionOptionsAction,
  listReferencedStepDefinitionOptionsAction,
} from '@/actions/step-definition/step-definition-actions'
import { getAllLocatorGroupsAction } from '@/actions/locator-groups/locator-group-actions'
import { getAllEnvironmentsAction } from '@/actions/environments/environment-actions'
import { getAllModulesAction } from '@/actions/modules/module-actions'
import { TemplateTestCaseNodeOrderMap } from '@/types/diagram/diagram'
import {
  getTemplateTestCaseByIdAction,
  updateTemplateTestCaseAction,
} from '@/actions/template-test-case/template-test-case-actions'
import { getAllLocatorsAction } from '@/actions/locator/locator-actions'
import { Metadata } from 'next'
import { presentationVocabulary } from '@/lib/presentation-vocabulary'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { stepInvocationSchema } from '../../../../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

export const metadata: Metadata = {
  title: 'Modify Case Template',
  description: 'Modify a template test case',
}

const ModifyTemplateTestCase = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const project = await requireActiveProjectForMutation()
  if (!id?.trim()) {
    return <div>Error: Invalid template test case id.</div>
  }

  const [
    templateCaseResponse,
    { data: stepDefinitions, error: stepDefinitionsError },
    { data: locators, error: locatorsError },
    { data: locatorGroups, error: locatorGroupsError },
    { data: environments, error: environmentsError },
    { data: modules, error: modulesError },
  ] = await Promise.all([
    getTemplateTestCaseByIdAction(id),
    listReadyStepDefinitionOptionsAction(project.id),
    getAllLocatorsAction(),
    getAllLocatorGroupsAction(),
    getAllEnvironmentsAction(),
    getAllModulesAction(),
  ])

  const { data, error } = templateCaseResponse

  if (error) {
    return <div>Error: {error}</div>
  }

  if (!data) {
    return <div>Error: Template test case not found.</div>
  }

  const templateTestCase = data as TemplateTestCase & {
    steps: (TemplateTestCaseStep & {
      parameters: TemplateTestCaseStepParameter[]
    })[]
    flowBlocks: (TemplateTestCaseFlowBlock & { nodes: TemplateTestCaseFlowBlockNode[] })[]
  }
  const defaultNodesOrder = templateTestCase.steps.reduce((acc, step) => {
    const nodeId = step.flowNodeId ?? step.id
    acc[nodeId] = {
      nodeId,
      order: step.order,
      label: step.label,
      gherkinStep: step.gherkinStep,
      icon: step.icon,
      parameters: ((step.parameters || []) as TemplateTestCaseStepParameter[]).map(
        (param: TemplateTestCaseStepParameter) => ({
          name: param.name,
          defaultValue: param.defaultValue,
          type: param.type,
          order: param.order,
        }),
      ),
      invocation: stepInvocationSchema.parse(JSON.parse(step.invocationJson)),
    }
    return acc
  }, {} as TemplateTestCaseNodeOrderMap)
  const { data: editorDefinitions, error: editorDefinitionsError } = await listReferencedStepDefinitionOptionsAction(
    Object.values(defaultNodesOrder).map(node => node.invocation.step),
  )
  if (
    stepDefinitionsError ||
    editorDefinitionsError ||
    locatorsError ||
    locatorGroupsError ||
    environmentsError ||
    modulesError
  ) {
    return (
      <div>
        Error:{' '}
        {stepDefinitionsError ||
          editorDefinitionsError ||
          locatorsError ||
          locatorGroupsError ||
          environmentsError ||
          modulesError}
      </div>
    )
  }
  return (
    <>
      <div className="mb-4">
        <PageHeader>Modify {presentationVocabulary.caseTemplate.singular}</PageHeader>
        <HeaderSubtitle>Modify a template test case</HeaderSubtitle>
      </div>
      <TemplateTestCaseForm
        onSubmitAction={updateTemplateTestCaseAction}
        expectedUpdatedAt={templateTestCase.updatedAt.toISOString()}
        returnPath={withProjectScope('/template-test-cases', templateTestCase.targetProjectId)}
        id={id}
        defaultTitle={templateTestCase.name}
        defaultDescription={templateTestCase.description || ''}
        stepDefinitions={(stepDefinitions ?? []) as import('@/types/step-definition-option').StepDefinitionOption[]}
        editorDefinitions={(editorDefinitions ?? []) as import('@/types/step-definition-option').StepDefinitionOption[]}
        locators={locators as Locator[]}
        locatorGroups={locatorGroups as LocatorGroup[]}
        environments={environments as Environment[]}
        modules={modules as Module[]}
        defaultNodesOrder={defaultNodesOrder}
        defaultFlowBlocks={templateTestCase.flowBlocks
          .slice()
          .sort((left, right) => left.order - right.order)
          .map(block => ({
            id: block.id,
            name: block.name,
            nodeIds: block.nodes.map(node => node.flowNodeId),
          }))}
        defaultValueInput={true}
      />
    </>
  )
}

export default ModifyTemplateTestCase
import { withProjectScope } from '@/lib/project-scope'
