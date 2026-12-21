import { z } from 'zod'
import { flowBlockSchema, testCaseStepsSchema } from './test-case-step-form-opts'

export const testCaseSchema = z.object({
  title: z.string().trim().min(3, { message: 'Title must be at least 3 characters' }),
  description: z.string().optional(),
  testSuiteIds: z.array(z.string()),
  tagIds: z.array(z.string()).optional(),
  flowBlocks: z.array(flowBlockSchema).default([]),
  steps: testCaseStepsSchema,
})
