import { z } from 'zod'
import { discoveryTargetUrlSchema } from './discovery-target-url'

// Bound to one Journey start. Never include this in a saved or copied brief.
export const analysisBrowserGrant = z
  .object({
    sessionId: z.string().uuid().optional(),
    recheck: z.literal(true).optional(),
    environmentId: z.string().min(1).max(256),
    scopeVersion: z.number().int().positive(),
    baseUrl: discoveryTargetUrlSchema,
  })
  .strict()
export type AnalysisBrowserGrant = z.infer<typeof analysisBrowserGrant>
