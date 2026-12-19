import { z } from 'zod'
import { customActionExtensionProposalSchema } from './custom-extension-contract'

const reviewHashSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)
export const compiledCustomExtensionSchema = z.object({
  schemaVersion: z.literal('1'),
  projectId: z.string().min(1).max(80),
  projectFingerprint: reviewHashSchema,
  extension: z.object({
    id: z.string().min(1).max(80),
    version: customActionExtensionProposalSchema.shape.version,
    title: customActionExtensionProposalSchema.shape.title,
    description: customActionExtensionProposalSchema.shape.description,
    inputs: z
      .array(
        z.object({
          name: z.string().min(1).max(80),
          type: z.enum(['string', 'number', 'boolean', 'locator', 'json']),
          required: z.boolean(),
        }),
      )
      .max(32),
    outputs: z
      .array(
        z.object({
          name: z.string().min(1).max(80),
          type: z.enum(['string', 'number', 'boolean', 'locator', 'json']),
        }),
      )
      .max(32),
  }),
  requiredCapabilities: z.array(z.string().min(1).max(80)).max(16),
  imports: z.array(z.object({ requested: z.string().max(500), compiled: z.string().max(2_000) })).max(32),
  source: z.string().max(65_536),
  compiledSource: z.string().max(262_144),
  sourceHash: reviewHashSchema,
  compiledHash: reviewHashSchema,
  cucumberModulePath: z.string().min(1).max(2_000),
})
