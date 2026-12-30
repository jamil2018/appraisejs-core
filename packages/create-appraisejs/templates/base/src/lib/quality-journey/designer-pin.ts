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

/** The design check that a scenario was approved with, if it has one. */
export function readDesignPin(enrichmentJson: string) {
  try {
    const { feasibilityNotes } = JSON.parse(enrichmentJson) as { feasibilityNotes?: unknown }
    const note: unknown = Array.isArray(feasibilityNotes) ? feasibilityNotes[0] : undefined
    return typeof note === 'string' ? designPinSchema.safeParse(JSON.parse(note)).data : undefined
  } catch {
    return undefined
  }
}
