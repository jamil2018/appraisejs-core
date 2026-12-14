import { z } from 'zod'
const kind = 'verified-design/v1'
export const designPinSchema = z
  .object({
    kind: z.literal(kind),
    verificationId: z.string().min(1),
    claimRevisionId: z.string().min(1),
    observationId: z.string().min(1),
    evidenceHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    mappingHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    operations: z.array(z.array(z.string()).min(1)).min(1),
  })
  .strict()
