import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { BackLink } from '@/components/navigation/back-link'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { Button } from '@/components/ui/button'
import PageHeader from '@/components/typography/page-header'
import React from 'react'
import { Metadata } from 'next'
import { getTestCaseFormRouteResources, getTestCaseRouteLoadError } from '../test-case-route-resource-helpers'
import { listReferencedStepDefinitionOptionsAction } from '@/actions/step-definition/step-definition-actions'

import { CreateFromTemplateForm } from './create-from-template-form'
import {
  loadCreateFromTemplateRouteResources,
  collectTemplateStepReferences,
  resolveTemplateTestCaseSelection,
} from './create-from-template-route-helpers'
import { getTemplateTestCasesWithSteps } from './create-from-template-helpers'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import Link from 'next/link'
import { authoringReturnTo } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Create Test Scenario From Template',
  description: 'Select a scenario template to create a new test scenario from',
}

const CreateTestCaseFromTemplate = async ({
  searchParams,
}: {
  searchParams?: Promise<{ templateTestCaseId?: string; back?: string }>
}) => {
  const resolvedSearchParams = searchParams ? await searchParams : {}
  const selectedTemplateTestCaseId = resolvedSearchParams.templateTestCaseId ?? ''
  const project = await requireActiveProjectForMutation()

  const back = authoringReturnTo(resolvedSearchParams.back, project.id)
  const { templateTestCasesResponse, resourceResponses } = await loadCreateFromTemplateRouteResources()
  const templateTestCases = getTemplateTestCasesWithSteps(templateTestCasesResponse.data)
  const editorDefinitionsResponse = await listReferencedStepDefinitionOptionsAction(
    collectTemplateStepReferences(templateTestCases),
  )
  const loadError = getTestCaseRouteLoadError([
    templateTestCasesResponse,
    ...Object.values(resourceResponses),
    editorDefinitionsResponse,
  ])

  if (loadError) {
    return <div>Error: {loadError}</div>
  }

  const { selectedTemplateTestCase, convertedTemplateData, conversionError } = resolveTemplateTestCaseSelection(
    templateTestCases,
    selectedTemplateTestCaseId,
  )

  if (selectedTemplateTestCase && (!convertedTemplateData || conversionError)) {
    return <div>{conversionError || 'Invalid scenario template'}</div>
  }

  const resources = getTestCaseFormRouteResources({ ...resourceResponses, editorDefinitionsResponse })

  return (
    <div>
      <div className="mb-3">
        {back && <BackLink href={back}>Back to Authoring</BackLink>}
        <PageHeader>Create Test Scenario From Template</PageHeader>
      </div>
      {templateTestCases.length === 0 ? (
        <CollectionEmpty
          title="No scenario templates yet"
          description="Create a reusable template or start a test scenario from scratch."
        >
          <Button
            nativeButton={false}
            render={<Link href={withProjectScope('/template-test-cases/create', project.id)} />}
          >
            Create scenario template
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href={withProjectScope('/test-cases/create', project.id)} />}
          >
            Start from scratch
          </Button>
        </CollectionEmpty>
      ) : (
        <CreateFromTemplateForm
          nativeFixtureProjectId={
            process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && project.automationFramework ? project.id : undefined
          }
          initialAuthoringView={(await readPersonalDefaults()).scenarioEditor}
          resources={resources}
          templateTestCases={templateTestCases}
          selectedTemplateTestCase={selectedTemplateTestCase}
          convertedTemplateData={convertedTemplateData}
          returnPath={back ?? withProjectScope('/test-cases', project.id)}
        />
      )}
    </div>
  )
}

export default CreateTestCaseFromTemplate
