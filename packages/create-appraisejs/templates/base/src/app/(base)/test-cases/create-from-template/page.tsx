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
  title: 'Create Test Case From Template',
  description: 'Select a template test case to create a new test case from',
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
  const { templateTestCasesResponse, resourceResponses } = await loadCreateFromTemplateRouteResources(project.id)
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
    return <div>{conversionError || 'Invalid template test case'}</div>
  }

  const resources = getTestCaseFormRouteResources({ ...resourceResponses, editorDefinitionsResponse })

  return (
    <div>
      <div className="mb-3">
        {back && (
          <Link href={back} className="app-focus text-sm text-info underline">
            Back to Authoring
          </Link>
        )}
        <PageHeader>Create Test Case From Template</PageHeader>
      </div>
      {templateTestCases.length === 0 ? (
        <CollectionEmpty
          title="No case templates yet"
          description="Create a reusable template or start a test case from scratch."
        >
          <Button
            nativeButton={false}
            render={<Link href={withProjectScope('/template-test-cases/create', project.id)} />}
          >
            Create case template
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
