import { z } from 'zod'
import { testSuiteSchema } from '@/constants/form-opts/test-suite-form-opts'

export const suitePrefillSchema = z.object({ name: testSuiteSchema.shape.name.max(160).optional() }).strict()
