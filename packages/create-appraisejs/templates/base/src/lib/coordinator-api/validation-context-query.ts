import { z } from 'zod'

const resourceTypes = [
  'modules',
  'testSuites',
  'testCases',
  'stepDefinitions',
  'locatorGroups',
  'locators',
  'environments',
] as const
const validationResourceTypeSchema = z.enum(resourceTypes, {
  error: () => `Invalid enum value. Expected ${resourceTypes.map(value => `'${value}'`).join(' | ')}`,
})

export function parseValidationResourceTypes(searchParams: URLSearchParams) {
  return z
    .array(validationResourceTypeSchema)
    .optional()
    .parse(searchParams.get('resourceTypes')?.split(',').filter(Boolean))
}
