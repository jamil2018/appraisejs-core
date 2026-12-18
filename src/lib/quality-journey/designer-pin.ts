import { z } from 'zod'
const verification = z
  .object({
    verificationId: z.string().min(1),
    claimRevisionId: z.string().min(1),
    observationId: z.string().min(1),
    evidenceHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict()
export const designPinSchema = verification
  .extend({
    kind: z.literal('verified-design/v1'),
    searchSetup: verification.optional(),
    publicDataHash: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    mappingHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    operations: z.array(z.array(z.string()).min(1)).min(1),
  })
  .strict()
