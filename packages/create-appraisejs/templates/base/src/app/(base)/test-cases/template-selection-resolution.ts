import {
  getConvertedTemplateTestCaseData,
  templateSelectionFieldValidator,
  type TemplateTestCaseWithSteps,
} from './create-from-template/create-from-template-helpers'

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

export function resolveTemplateSelection({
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
