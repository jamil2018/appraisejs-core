import { hasNativeScenarioBindings } from '@/lib/engine-native/native-scenario-bindings'
import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { BackLink } from '@/components/navigation/back-link'
import prisma from '@/config/db-config'
import { hasTestCaseEditCoverage } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { DiscussRecordLink } from '@/components/navigation/discuss-record-link'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { getTestCaseByIdAction, updateTestCaseAction } from '@/actions/test-case/test-case-actions'
import React from 'react'
import Link from 'next/link'
import TestCaseForm from '../../test-case-form'
import PageHeader from '@/components/typography/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { journeyRecordBriefHref } from '@/lib/quality-journey/record-context'
import { authoringReturnTo, withAuthoringReturn } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'
import { createTagAction } from '@/actions/tags/tag-actions'
import { createTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { Metadata } from 'next'
import { listReferencedStepDefinitionOptionsAction } from '@/actions/step-definition/step-definition-actions'

import {
  buildNodeOrderFromTestCaseSteps,
  buildFlowBlocksFromTestCaseRows,
  getEditableTestCase,
} from '../../editable-test-case-helpers'
import {
  getTestCaseFormRouteResources,
  getTestCaseRouteLoadError,
  loadTestCaseFormResourceResponses,
} from '../../test-case-route-resource-helpers'

export const metadata: Metadata = {
  title: 'Modify Test Scenario',
  description: 'Modify a test scenario',
}

function TestCaseEditorHeader({
  testCase,
}: {
  testCase: Pick<NonNullable<ReturnType<typeof getEditableTestCase>>, 'id' | 'title' | 'targetProjectId'>
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <PageHeader>Modify Test Scenario</PageHeader>
        <p className="truncate text-sm text-muted-foreground">{testCase.title}</p>
      </div>
      {testCase.targetProjectId && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={
              <Link href={journeyRecordBriefHref(testCase.targetProjectId, { kind: 'test-case', id: testCase.id })} />
            }
          >
            Use in a Journey
          </Button>
          <DiscussRecordLink projectId={testCase.targetProjectId} reference={{ kind: 'test-case', id: testCase.id }} />
        </div>
      )}
    </div>
  )
}

const ModifyTestCase = async ({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ back?: string }>
}) => {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const testCaseResponse = await getTestCaseByIdAction(id)
  if (testCaseResponse.error) {
    return (
      <AuthoringLoadError
        title="Modify Test Scenario"
        listHref="/test-cases"
        listLabel="Back to test scenarios"
        message={testCaseResponse.error}
      />
    )
  }
  const testCase = getEditableTestCase(testCaseResponse.data)
  if (!testCase) {
    return (
      <AuthoringLoadError
        title="Modify Test Scenario"
        listHref="/test-cases"
        listLabel="Back to test scenarios"
        message={'Invalid test scenario'}
      />
    )
  }

  const back = authoringReturnTo(query?.back, testCase.targetProjectId)
  if (
    hasNativeScenarioBindings(testCase) ||
    !(await hasTestCaseEditCoverage(prisma, testCase.targetProjectId, testCase.id))
  ) {
    const detail = withProjectScope('/test-cases/' + encodeURIComponent(id), testCase.targetProjectId)
    const href = back ? withAuthoringReturn(detail, back) : detail
    return (
      <div className="space-y-4">
        <PageHeader>Modify Test Scenario</PageHeader>
        <Alert>
          <AlertTitle>{testCase.title}</AlertTitle>
          <AlertDescription>
            {hasNativeScenarioBindings(testCase)
              ? 'Open the scenario to review its native flow, sessions or API clients before changing the saved steps.'
              : 'Editing is unavailable because the required coverage and association checks could not be verified for this scenario.'}
          </AlertDescription>
        </Alert>
        <BackLink href={href}>Open scenario</BackLink>
        <Button nativeButton={false} variant="outline" render={<Link href={href + '&view=flow'} />}>
          View flow
        </Button>
      </div>
    )
  }

  const resourceResponses = await loadTestCaseFormResourceResponses()
  const defaultNodesOrder = buildNodeOrderFromTestCaseSteps(testCase.steps)
  const editorDefinitionsResponse = await listReferencedStepDefinitionOptionsAction(
    Object.values(defaultNodesOrder).map(node => node.invocation.step),
  )
  const loadError = getTestCaseRouteLoadError([
    testCaseResponse,
    ...Object.values(resourceResponses),
    editorDefinitionsResponse,
  ])

  if (loadError) {
    return (
      <AuthoringLoadError
        title="Modify Test Scenario"
        listHref="/test-cases"
        listLabel="Back to test scenarios"
        message={loadError}
      />
    )
  }

  const resources = getTestCaseFormRouteResources({ ...resourceResponses, editorDefinitionsResponse })

  return (
    <>
      {back && <BackLink href={back}>Back to Authoring</BackLink>}
      <TestCaseEditorHeader testCase={testCase} />
      <TestCaseForm
        nativeFixtureProjectId={
          process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' ? testCase.targetProjectId : undefined
        }
        initialAuthoringView={(await readPersonalDefaults()).scenarioEditor}
        onSubmitAction={updateTestCaseAction}
        id={id}
        defaultTitle={testCase.title}
        expectedUpdatedAt={testCase.updatedAt.toISOString()}
        returnPath={back ?? withProjectScope('/test-cases', testCase.targetProjectId)}
        defaultDescription={testCase.description}
        defaultTestSuiteIds={testCase.testSuiteIds}
        defaultTagIds={testCase.tagIds}
        {...resources}
        defaultNodesOrder={defaultNodesOrder}
        defaultFlowBlocks={buildFlowBlocksFromTestCaseRows(testCase.flowBlocks)}
        onCreateTestSuiteAction={createTestSuiteAction}
        onCreateTagAction={createTagAction}
      />
    </>
  )
}

export default ModifyTestCase
