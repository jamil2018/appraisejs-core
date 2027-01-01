import { createTestCaseAction } from '@/actions/test-case/test-case-actions'
import { createTagAction } from '@/actions/tags/tag-actions'
import { createTestSuiteAction } from '@/actions/test-suite/test-suite-actions'

import TestCaseForm from '../test-case-form'
import type { TestCaseFormRouteResources } from '../test-case-route-resource-helpers'
import type { TemplateTestCaseWithSteps } from './create-from-template-types'
import type { getConvertedTemplateTestCaseData } from './create-from-template-conversion-helpers'

type CreateFromTemplateFormProps = {
  initialAuthoringView?: 'graph' | 'linear'
  resources: TestCaseFormRouteResources
  templateTestCases: TemplateTestCaseWithSteps[]
  selectedTemplateTestCase: TemplateTestCaseWithSteps | null
  convertedTemplateData: ReturnType<typeof getConvertedTemplateTestCaseData>['convertedData'] | null
  returnPath: string
  nativeFixtureProjectId?: string
}

export function CreateFromTemplateForm({
  resources,
  initialAuthoringView,
  templateTestCases,
  selectedTemplateTestCase,
  convertedTemplateData,
  returnPath,
  nativeFixtureProjectId,
}: CreateFromTemplateFormProps) {
  return (
    <TestCaseForm
      initialAuthoringView={initialAuthoringView}
      defaultNodesOrder={convertedTemplateData?.nodesOrder ?? {}}
      defaultFlowBlocks={convertedTemplateData?.flowBlocks ?? []}
      {...resources}
      onSubmitAction={createTestCaseAction}
      returnPath={returnPath}
      nativeFixtureProjectId={nativeFixtureProjectId}
      onCreateTestSuiteAction={createTestSuiteAction}
      onCreateTagAction={createTagAction}
      templateTestCases={templateTestCases}
      defaultTemplateTestCaseId={selectedTemplateTestCase?.id}
      defaultTitle={selectedTemplateTestCase?.name || ''}
      defaultDescription={selectedTemplateTestCase?.description || ''}
      defaultTestSuiteIds={convertedTemplateData?.testSuiteIds}
    />
  )
}
