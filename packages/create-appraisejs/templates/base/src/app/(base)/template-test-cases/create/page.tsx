import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Blocks } from 'lucide-react'
import React from 'react'
import TemplateTestCaseForm from '../template-test-case-form'
import { createTemplateTestCaseAction } from '@/actions/template-test-case/template-test-case-actions'
import { Metadata } from 'next'
import { presentationVocabulary } from '@/lib/presentation-vocabulary'

import { loadCreateTemplateTestCasePageData } from '../create-template-test-case-page-data'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: `${presentationVocabulary.caseTemplate.create}`,
  description: 'Create a new template test case to quickly create test cases',
}

const CreateTemplateTestCase = async () => {
  const projectPromise = requireActiveProjectForMutation()
  const pageData = await loadCreateTemplateTestCasePageData()

  if (pageData.status === 'error') {
    return <div>Error: {pageData.message}</div>
  }

  const project = await projectPromise

  return (
    <>
      <div className="mb-4">
        <PageHeader>
          <span className="flex items-center">
            <Blocks className="mr-2 size-8" />
            {presentationVocabulary.caseTemplate.create}
          </span>
        </PageHeader>
        <HeaderSubtitle>Create a new template test case to quickly create test cases</HeaderSubtitle>
      </div>
      <TemplateTestCaseForm
        defaultNodesOrder={{}}
        stepDefinitions={pageData.stepDefinitions}
        locators={pageData.locators}
        locatorGroups={pageData.locatorGroups}
        environments={pageData.environments}
        modules={pageData.modules}
        onSubmitAction={createTemplateTestCaseAction}
        returnPath={withProjectScope('/template-test-cases', project.id)}
        defaultValueInput={true}
      />
    </>
  )
}

export default CreateTemplateTestCase
