import { createTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { TestSuiteForm } from '../test-suite-form'
import PageHeader from '@/components/typography/page-header'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { getAllTestCasesAction } from '@/actions/test-case/test-case-actions'
import { getAllModulesAction } from '@/actions/modules/module-actions'
import { getAllTagsAction } from '@/actions/tags/tag-actions'
import { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { testSuiteFormOpts } from '@/constants/form-opts/test-suite-form-opts'
import { readSuiteOffer } from '@/services/conversation/suite-creation'
import { ServiceError } from '@/services/shared/errors'
import { createReviewedSuiteAction } from './reviewed-suite-action'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { authoringHref } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'

import { getModuleRows, getTagRows, getTestCasePickerRows } from '../test-suite-helpers'

export const metadata: Metadata = {
  title: 'Create Test Suite',
  description: 'Create a new test suite to run your tests against',
}

const CreateTestSuite = async ({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const [project, query] = await Promise.all([requireActiveProjectForMutation(), searchParams])
  const { fromChat, offer, module: moduleId } = query
  const formResources = Promise.all([getAllTestCasesAction(), getAllModulesAction(), getAllTagsAction()])
  if (
    (fromChat !== undefined || offer !== undefined) &&
    (typeof fromChat !== 'string' || !fromChat || typeof offer !== 'string' || !offer)
  )
    notFound()
  const scope =
    typeof fromChat === 'string' && typeof offer === 'string'
      ? { targetProjectId: project.id, conversationId: fromChat, messageId: offer }
      : null
  const saved = scope
    ? await readSuiteOffer(scope).catch(error => {
        if (error instanceof ServiceError && (error.code === 'NOT_FOUND' || error.code === 'VALIDATION')) notFound()
        throw error
      })
    : null
  const redirectPath =
    !scope && typeof moduleId === 'string'
      ? authoringHref(project.id, { module: moduleId, view: 'suites' })
      : withProjectScope(
          scope ? `/conversations/${encodeURIComponent(scope.conversationId)}` : '/test-suites',
          project.id,
        )
  if (saved?.receipt) redirect(redirectPath)
  const [testCasesResponse, moduleListResponse, tagsResponse] = await formResources

  const loadError = testCasesResponse.error || moduleListResponse.error || tagsResponse.error
  if (loadError) {
    return (
      <AuthoringLoadError
        title="Create Test Suite"
        listHref="/test-suites"
        listLabel="Back to test suites"
        message={loadError}
      />
    )
  }

  const testCases = getTestCasePickerRows(testCasesResponse.data)
  const moduleList = getModuleRows(moduleListResponse.data)
  const tags = getTagRows(tagsResponse.data)
  const scopedModule =
    !scope && typeof moduleId === 'string' ? moduleList.find(module => module.id === moduleId) : undefined
  if (!scope && moduleId !== undefined && !scopedModule) notFound()

  return (
    <>
      <div className="mb-4">
        <PageHeader>Create Test Suite</PageHeader>
        <HeaderSubtitle>Create a new test suite to run your tests against</HeaderSubtitle>
      </div>
      <TestSuiteForm
        successTitle="Suite created"
        successMessage="Test suite created successfully"
        defaultValues={
          saved
            ? { ...testSuiteFormOpts.defaultValues, name: saved.prefill.name ?? '' }
            : scopedModule
              ? { ...testSuiteFormOpts.defaultValues, moduleId: scopedModule.id }
              : undefined
        }

        onSubmitAction={scope ? createReviewedSuiteAction.bind(null, scope) : createTestSuiteAction}
        redirectPath={redirectPath}
        testCases={testCases}
        moduleList={scopedModule ? [scopedModule] : moduleList}
        tags={tags}
      />
    </>
  )
}

export default CreateTestSuite
