import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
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
  description: 'Create a new scenario template to quickly create test scenarios',
}

const CreateTemplateTestCase = async () => {
  const project = await requireActiveProjectForMutation()
  const pageData = await loadCreateTemplateTestCasePageData()

  if (pageData.status === 'error') {
    return <div>Error: {pageData.message}</div>
  }

  return (
    <>
      <div className="mb-4">
        <PageHeader>{presentationVocabulary.caseTemplate.create}</PageHeader>
        <HeaderSubtitle>Create a new scenario template to quickly create test scenarios</HeaderSubtitle>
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
