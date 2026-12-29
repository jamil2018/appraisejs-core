import {
  templateTestCaseToTestCaseConverter,
  validateConvertedTestCaseData,
  type ConvertedTestCaseData,
} from '@/lib/transformers/template-test-case-converter'

import type { TemplateTestCaseWithSteps } from './create-from-template-types'

export function getConvertedTemplateTestCaseData(templateTestCase: TemplateTestCaseWithSteps): {
  convertedData: ConvertedTestCaseData | null
  error: string | null
} {
  const convertedData = templateTestCaseToTestCaseConverter(templateTestCase)
  // Template block IDs are persistent primary keys. Each generated case needs
  // its own block identities, while its graph node references stay intact.
  convertedData.flowBlocks = convertedData.flowBlocks.map(block => ({ ...block, id: crypto.randomUUID() }))
  const validation = validateConvertedTestCaseData(convertedData)

  if (!validation.isValid) {
    return {
      convertedData: null,
      error: validation.errors[0] || 'Invalid test scenario',
    }
  }

  return {
    convertedData,
    error: null,
  }
}
