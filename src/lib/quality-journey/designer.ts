import { z } from 'zod'

const path = z
  .string()
  .regex(/^\/(?!\/)[a-zA-Z0-9_/-]*$/)
  .max(300)
const id = z.string().min(1).max(200)
const publicExample = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[\p{L}\p{N} .,!?_'’()–-]+$/u)
  .refine(text => !/\d{6}|[\w-]{32}|password|secret|bearer|token/i.test(text))
export const designProbeSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
    requirementIds: z.array(id).min(1).max(128),
    kind: z.enum(['inspect', 'fill', 'search', 'detail', 'empty', 'blank']),
    route: path,
    region: z.enum(['header', 'main']).optional(),
    query: publicExample.optional(),
    expected: publicExample.optional(),
    detailRoute: path.optional(),
  })
  .strict()
  .refine(
    p =>
      (p.kind === 'fill' || !!p.expected) &&
      (['blank', 'inspect'].includes(p.kind) ? !p.query : !!p.query) &&
      (p.kind === 'detail' ? !!p.detailRoute : !p.detailRoute),
  )
export type DesignProbe = z.infer<typeof designProbeSchema>
export const designResponses = [
  'Expected change',
  'Possible regression',
  'Different context or data',
  'Unsure',
] as const
export const designerCommandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('authorize'),
      environmentId: id,
      probes: z.array(designProbeSchema).min(1).max(16),
      allowSearch: z.boolean(),
      useStartGrant: z.literal(true).optional(),
      loadResources: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('answer'),
      questionId: id,
      choice: z.enum(designResponses),
      note: z.string().trim().max(1000),
    })
    .strict(),
  z.object({ type: z.literal('resume') }).strict(),
  z.object({ type: z.literal('invalidate'), claimRevisionId: id }).strict(),
])
export type DesignerCommand = z.infer<typeof designerCommandSchema>
export type DesignerView = {
  recheckApproved?: boolean
  preview?: {
    path: string
    observed: boolean
    controls: { name: string; role: string; region: string; enabled: boolean }[]
  }[]
  candidates?: { subject: string; signal: string; action: string }[]
  version: number
  status: 'WAITING' | 'AUTHORIZE' | 'RUNNING' | 'QUESTIONS' | 'READY' | 'PAUSED' | 'UNKNOWN'
  routes: string[]
  environments: { id: string; origin: string }[]
  requirements: { id: string; label: string }[]
  probes: DesignProbe[]
  observations: {
    id: string
    route: string
    capturedAt: string
    complete: boolean
    tree: { name: string; role: string; region: string; enabled: boolean }[]
  }[]
  questions: {
    id: string
    probeId: string
    prior: string
    current: string
    reason: string
    observationIds: string[]
    choice: (typeof designResponses)[number] | null
    note: string
    open: boolean
  }[]
  checks: {
    id: string
    probeId: string
    claimRevisionId: string
    subject: string
    signal: string
    status: string
    observationIds: string[]
    reused: boolean
  }[]
  checkpoints: { operation: string; status: string; time: string }[]
}
