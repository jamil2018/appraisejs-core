import { relatedSubjects } from './ranking'
import { z } from 'zod'
import type { ProjectChatTools } from '@/services/conversation/project-chat-tools'
import { decisionSchema, normalize, publicText } from './contracts'
import type { Entry, Proposal, RequestScope } from './types'

const lookup = z
  .object({ subject: z.string().trim().min(1).max(120), purpose: z.enum(['review', 'design', 'compare']) })
  .strict()
const proposal = decisionSchema
  .pick({ subject: true, property: true, value: true, kind: true, sourceId: true, predecessor: true })
  .strict()
const design = z
  .object({
    basis: z.array(z.string().length(64)).min(1).max(6),
    checks: z.array(z.string().min(1).max(180).refine(publicText)).min(1).max(5),
  })
  .strict()
const string = { type: 'string' }
function definition(name: string, description: string, properties: object) {
  return {
    name,
    description,
    type: 'function' as const,
    strict: true,
    parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  }
}
const definitions = [
  definition(
    'read_project_memory',
    'Read the selected evidence. Use * for all selected subjects, or give a short subject. An exact subject takes priority over related terms. Clarify ambiguous matches.',
    { subject: string, purpose: { ...string, enum: lookup.shape.purpose.options } },
  ),
  definition(
    'propose_project_memory',
    'Draft one atomic claim from this question for human review. Use empty sourceId for the question or a returned evidence ID for inference. Only for corrections, give the exact returned assertion ID as predecessor. Its labels will be retained. Otherwise leave predecessor empty. Never saves or approves.',
    {
      subject: string,
      property: string,
      value: string,
      kind: { ...string, enum: ['ASSERTION', 'INFERENCE'] },
      sourceId: string,
      predecessor: string,
    },
  ),
  definition(
    'draft_memory_checks',
    'Suggest checks only from the established expectations returned. Provide basis IDs. Never run or give a verdict.',
    { basis: { type: 'array', items: string }, checks: { type: 'array', items: string } },
  ),
]
function project(e: Entry) {
  return {
    id: e.id,
    group: e.group,
    subject: e.subject,
    property: e.property,
    value: e.preview,
    route: e.route,
    kind: e.kind,
    status: e.status,
    mode: e.mode,
  }
}
function receipt(text: string, data?: unknown) {
  return {
    status: 'ok' as const,
    result: { text, records: [] },
    projection: data ? { status: 'ok' as const, data } : { status: 'local_only' as const },
    requiresReview: false,
  }
}
function describe(entries: Entry[]) {
  return (
    entries
      .map(e =>
        [e.subject + ' · ' + e.property + ' · ' + e.preview, e.status + ' · ' + e.kind + ' · ' + e.id].join('\n'),
      )
      .join('\n') || 'No eligible evidence. Clarify the intended rule.'
  )
}

function validInference(p: { kind: string }, origin: Entry | undefined, request: RequestScope) {
  return (
    !!origin &&
    p.kind === 'INFERENCE' &&
    !['INFERENCE', 'ASSERTION'].includes(origin.kind) &&
    origin.environmentId === request.environmentId &&
    origin.route === request.route
  )
}
function correctedDraft(prior: Entry | undefined, result: Proposal) {
  if (prior?.kind !== 'ASSERTION' || result.kind !== 'ASSERTION' || prior.pendingReview) return
  if (prior.route !== result.route || prior.environmentId !== result.environmentId) return
  return { ...result, subject: prior.subject, property: prior.property }
}

function proposed(input: unknown, entries: Entry[], request: RequestScope): Proposal | undefined {
  const parsed = proposal.safeParse(input)
  if (!parsed.success) return
  const p = parsed.data
  const origin = entries.find(e => e.id === p.sourceId)
  const result = { ...p, environmentId: request.environmentId, route: request.route }
  if (p.sourceId && !validInference(p, origin, request)) return
  if (p.predecessor) {
    const prior = entries.find(e => e.id === p.predecessor)
    return correctedDraft(prior, result)
  }
  return result
}
function proposedChecks(input: unknown, items: Entry[], accept: (checks: z.infer<typeof design>) => void) {
  const parsed = design.safeParse(input)
  if (!parsed.success) return
  const rules = items.filter(
    e => e.status === 'ESTABLISHED' && e.mode === 'DIRECT' && ['ASSERTION', 'REQUIREMENT'].includes(e.kind),
  )
  if (!rules.length || items.some(e => e.status === 'DISPUTED')) return
  if (!parsed.data.basis.every(id => rules.some(r => r.id === id))) return
  accept(parsed.data)
  return receipt(
    'Suggested checks · verify against the target\n' +
      parsed.data.checks.join('\n') +
      '\nBasis · ' +
      parsed.data.basis.join(', '),
  )
}

function parsedArguments(raw: string) {
  if (raw.length > 2048) return
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return
  }
}

// Only this registry is supplied to a consented turn. The caller cannot set project,
// account, route, environment or the set of authorized records through tool arguments.
export function memoryTools(selected: Entry[], request: RequestScope) {
  let items: Entry[] | undefined
  let draft: Proposal | undefined
  let checks: z.infer<typeof design> | undefined
  let finished = false
  function lookupSelection(args: unknown) {
    const result = lookup.safeParse(args)
    if (!result.success) return { status: 'invalid' as const }
    const subject = normalize(result.data.subject)
    const exact = selected.filter(e => subject === '*' || normalize(e.subject) === subject)
    // Match only what the user explicitly selected for transport. Neither
    // local labels, source pointers nor private case titles are searchable here.
    items = exact.length ? exact : relatedSubjects(selected, subject)
    return receipt(describe(items), { entries: items.map(project) })
  }
  function reviewDraft(args: unknown, data: Entry[]) {
    draft = proposed(args, data, request)
    return draft ? receipt('Proposed for local review. Nothing has been saved.') : { status: 'invalid' as const }
  }
  const registry: ProjectChatTools = {
    definitions,
    capabilities: definitions.map(({ name }) => ({
      name,
      kind: name === 'read_project_memory' ? 'read' : 'editable draft',
      output: name === 'read_project_memory' ? 'minimal eligible' : 'local only',
    })),
    async execute(name, raw) {
      const invalid = { status: 'invalid' as const }
      if (finished) return invalid
      const args = parsedArguments(raw)
      if (name === 'read_project_memory' && !items) return lookupSelection(args)
      if (!items) return invalid
      finished = true
      if (name === 'propose_project_memory') return reviewDraft(args, items)
      if (name === 'draft_memory_checks')
        return (
          proposedChecks(args, items, value => {
            checks = value
          }) ?? invalid
        )
      return invalid
    },
  }
  return { registry, checks: () => checks, proposal: () => draft, read: () => items }
}
