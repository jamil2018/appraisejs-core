import { searchCases, type SearchCase } from './behavior-cases'
import { z } from 'zod'

const path = z
  .string()
  .regex(/^\/(?!\/)[a-zA-Z0-9_/-]*$/)
  .max(300)
const id = z.string().min(1).max(200)
const publicText = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[\p{L}\p{N} .,!?_'’()–-]+$/u)
  .refine(text => !/\d{6}|[\w-]{32}|password|secret|bearer|token/i.test(text))
const publicExample = z.string().trim().pipe(publicText)
// Issued only by the server from approved, public discovery. A client may
// submit a fixed example but cannot supply its own runtime selection rule.
export const publicDataRuleSchema = z
  .object({
    source: z.literal('public'),
    articlesOnly: z.boolean(),
    first: z.boolean(),
    different: z.literal(true).optional(),
    setup: z.enum(['FIRST', 'TYPO']).optional(),
    role: z.enum(['heading', 'link', 'item']).optional(),
    variant: z.enum([...searchCases, 'BODY_WORD']),
  })
  .strict()
export const designProbeSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/),
    criterionIndices: z.array(z.number().int().nonnegative()).min(1).max(256).optional(),
    requirementIds: z.array(id).min(1).max(128),
    kind: z.enum(['activate', 'type', 'inspect', 'fill', 'search', 'detail', 'empty', 'blank']),
    route: path,
    // The approved criterion names this page, so the scenario title does too.
    namedPage: z.literal(true).optional(),
    region: z.enum(['header', 'main']).optional(),
    targetRole: z.enum(['searchbox', 'textbox', 'link', 'button', 'heading', 'status']).optional(),
    fieldName: z.string().min(1).max(120).optional(),
    live: z.literal(true).optional(),
    initialQuery: publicExample.refine(v => v.length <= 80).optional(),
    pressEnter: z.literal(true).optional(),
    retainQuery: z.literal(true).optional(),
    // A generated boundary query may end in a space. Preserve it through plan replay.
    query: publicText.refine(value => !!value.trim()).optional(),
    expected: publicExample.optional(),
    detailRoute: path.optional(),
    dataRule: publicDataRuleSchema.optional(),
  })
  .strict()
  .refine(
    p =>
      (!p.live || (!!p.fieldName && !!p.region && !p.pressEnter && ['search', 'empty'].includes(p.kind))) &&
      !!p.initialQuery === !!p.dataRule?.setup &&
      (!p.initialQuery ||
        (p.live &&
          p.initialQuery !== p.query &&
          p.kind === 'search' &&
          p.dataRule?.variant === 'MATCH' &&
          (p.dataRule.setup === 'FIRST' ? !!p.dataRule.different : p.initialQuery === p.query + 'x'))) &&
      (!p.dataRule?.different || (p.kind === 'search' && p.dataRule.variant === 'MATCH')) &&
      (!p.dataRule ||
        ((p.kind === 'search' || p.kind === 'empty' || p.kind === 'type') &&
          (p.kind === 'empty') === ['NO_MATCH', 'PUNCTUATION', 'LONG_TERM'].includes(p.dataRule.variant))) &&
      (p.kind === 'activate'
        ? !!p.fieldName && !!p.region && (p.targetRole === 'button' || p.targetRole === 'link')
        : p.kind === 'type'
          ? !!p.fieldName && !!p.region && p.targetRole === 'textbox'
          : !p.targetRole || p.kind === 'inspect') &&
      (p.kind === 'fill' || !!p.expected) &&
      (['blank', 'inspect', 'activate'].includes(p.kind) ? !p.query : !!p.query) &&
      (p.kind === 'detail' ? !!p.detailRoute : !p.detailRoute),
  )
export type DesignProbe = z.infer<typeof designProbeSchema>
const designResponses = ['Expected change', 'Possible regression', 'Different context or data', 'Unsure'] as const
export const publicExampleSchema = z
  .object({
    role: z.enum(['heading', 'link', 'option', 'item']),
    title: publicExample.refine(value => value.length <= 80),
    word: publicExample.refine(value => /^\p{L}{4,24}$/u.test(value)).optional(),
  })
  .strict()
export type PublicExample = z.infer<typeof publicExampleSchema>
const example = z.object({ query: publicExample.refine(value => value.length <= 80), expected: publicExample }).strict()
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
  z.object({ type: z.literal('searchExamples'), match: example.optional(), empty: example.optional() }).strict(),
  z
    .object({
      type: z.literal('discoverExamples'),
      emptyMessage: publicExample.optional(),
    })
    .strict(),
  z.object({ type: z.literal('chooseTarget'), fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict(),
  z.object({ type: z.literal('automatic') }).strict(),
  z.object({ type: z.literal('refreshDiscovery') }).strict(),
  z.object({ type: z.literal('retryInspection') }).strict(),
  z.object({ type: z.literal('allowEffect'), fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict(),
  z.object({ type: z.literal('allowPage'), fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict(),
  z.object({ type: z.literal('resume') }).strict(),
  z.object({ type: z.literal('invalidate'), claimRevisionId: id }).strict(),
])
export type DesignerCommand = z.infer<typeof designerCommandSchema>
/** Before approval: every page that Scenario design would check, or the criteria it could not check on any page. */
export type CriteriaCheck = { pages?: string[]; unsupported: { key?: string; statement: string }[] }
export type DesignerView = {
  criteriaCheck?: CriteriaCheck
  canReviseCriteria?: boolean
  permission?: { fingerprint: string; page: string; action?: string; once?: string }
  automatic?: boolean
  searchRequest?: {
    known?: { title?: string; emptyMessage?: string; emptyQuery?: string }
    discovery?: { exhausted: boolean; needsMessage: boolean }
    variants?: SearchCase[]
    page: string
    label: string
    match: boolean
    empty: boolean
  }
  discoveryRecovery?: 'REFRESH' | 'BLOCKED'
  interruptedPage?: string
  retryInspection?: boolean
  targetChoice?: {
    name: string
    route: string
    action: string
    expected: string
    options: { label: string; fingerprint: string }[]
  }
  issues?: (DesignerView['questions'][number] & {
    kind: 'regression' | 'technical' | 'access' | 'review'
    attempts?: number
    behavior?: string
    outcome?: string
  })[]
  preview?: {
    path: string
    observed: boolean
    partial?: boolean
    limitations?: string[]
    controls: { name: string; role: string; region: string; enabled: boolean }[]
  }[]
  version: number
  status: 'WAITING' | 'AUTHORIZE' | 'RUNNING' | 'QUESTIONS' | 'ATTENTION' | 'READY' | 'PAUSED' | 'UNKNOWN'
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

/** Approved criteria that no available browser check, search or choice can turn into a design. */
export function needsCriteriaChange(view: DesignerView | null) {
  return (
    view?.status === 'AUTHORIZE' && !view.permission && !view.automatic && !view.searchRequest && !view.targetChoice
  )
}
