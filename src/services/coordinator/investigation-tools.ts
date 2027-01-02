import { z } from 'zod'
export const experimentSchema = z
  .object({
    tool: z.enum(['inspect', 'fill', 'submit', 'activate']),
    route: z.string().min(1).max(1024),
    region: z.enum(['header', 'main']),
    role: z.enum(['textbox', 'searchbox', 'heading', 'button', 'link', 'status']),
    field: z.string().max(120),
    value: z.string().max(80),
    expected: z.string().max(128),
    purpose: z.string().trim().min(1).max(300),
  })
  .strict()
export const observationSchema = z
  .object({
    probe: z.string().max(300),
    outcome: z.enum(['observed', 'absent', 'unknown', 'blocked']),
    detail: z.string().max(4000),
  })
  .strict()
export const verdictSchema = z.enum([
  'TARGET_DEFECT',
  'VALIDATION_DEFECT',
  'ENVIRONMENT',
  'DATA_ISSUE',
  'INTERMITTENT',
  'INCONCLUSIVE',
])
export type Experiment = z.infer<typeof experimentSchema>
export type Observation = z.infer<typeof observationSchema>
export type Verdict = z.infer<typeof verdictSchema>

export const investigationLimits = { initial: 6, extension: 3, maximum: 18, batches: 9, leaseMs: 600_000 }
export const behaviorSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    statement: z.string().trim().min(1).max(300),
    subfeature: z.string().trim().max(80),
    confidence: z.enum(['HIGH', 'MEDIUM']),
    citations: z.array(z.number().int().positive()).min(1).max(investigationLimits.maximum),
  })
  .strict()
