import { z } from 'zod'
import { readProjectMemoryAction } from '@/actions/project-memory/read'
import { monetaryAssertion } from '@/services/project-memory/facts'
import type { MemoryFact } from '@/services/project-memory/types'
import { quote } from './quotes'

const id = z.string().min(1).max(180)
const dollars = z.number().int().min(1).max(999)
const rule = z.object({ id, dollars }).strict()
const observed = rule.extend({ free: z.boolean() }).strict()
const assertion = rule.extend({ predecessor: id.nullable() }).strict()
const projection = z
  .object({
    assertions: z.array(assertion).max(4),
    rules: z.array(rule).max(4),
    quotes: z.array(observed).max(6),
    intent: z.array(z.object({ id, match: id.nullable() }).strict()).max(4),
  })
  .strict()
const lookup = z.object({ feature: z.literal('Free shipping'), purpose: z.literal('compare') }).strict()
const boundary = z
  .object({ requirement: id, observations: z.array(id).min(1).max(6), below: dollars, at: dollars })
  .strict()
function parameters(properties: object) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}

function approvedAmount(fact: MemoryFact) {
  if (fact.kind !== 'Approved requirement' || fact.needsReview || !fact.id.endsWith(':minimum')) return
  const value = monetaryAssertion(fact.statement.split('. ')[0], [{ id: 'module', name: fact.feature }])
  if (value?.subject !== 'threshold/$') return
  const amount = dollars.safeParse(Number(value.statement.split('$').at(-1)))
  if (amount.success) return { id: fact.id, dollars: amount.data }
}

// Only the explicitly approved numeric property and typed, source-linked
// observations are eligible to compute expectations and comparisons.
function provisional(fact: MemoryFact) {
  if (
    fact.kind !== 'User assertion' ||
    fact.state !== 'Provisional' ||
    !fact.statement.startsWith(fact.feature + ' threshold $')
  )
    return
  const amount = dollars.safeParse(Number(fact.statement.split('$').at(-1)))
  if (amount.success) return { id: fact.id, dollars: amount.data, predecessor: fact.predecessorId ?? null }
}
function observation(fact: MemoryFact) {
  if (fact.kind !== 'Observation' || !fact.id.startsWith('quote:')) return
  const value = quote(fact.statement)
  if (value) return { id: fact.id, ...value }
}

export function projectEvidence(facts: MemoryFact[], feature = 'Free shipping') {
  const rules = [],
    quotes: z.infer<typeof observed>[] = [],
    intent = [],
    assertions = []
  for (const fact of facts) {
    if (fact.feature !== feature || fact.freshness !== 'Current') continue
    const claim = provisional(fact)
    if (claim) assertions.push(claim)
    if (fact.state !== 'Established') continue
    const minimum = approvedAmount(fact)
    if (minimum) rules.push(minimum)
    if (fact.kind === 'Test intent') intent.push(fact)
    const value = observation(fact)
    if (value) quotes.push(value)
  }
  return projection.parse({
    rules,
    quotes,
    assertions,
    intent: intent.map(item => ({
      id: item.id,
      match: matchingQuote(item, quotes),
    })),
  })
}

// An exact structured match is a reference, never another observation.
function matchingQuote(item: MemoryFact, quotes: z.infer<typeof observed>[]) {
  const value = quote(item.statement)
  if (!value) return null
  const matches = quotes.filter(q => q.dollars === value.dollars && q.free === value.free)
  return matches.length === 1 ? matches[0].id : null
}

async function read(project: string, feature: string) {
  const result = await readProjectMemoryAction(project)
  if ('error' in result || result.limited) return
  return projectEvidence(result.facts, feature)
}

type Data = z.infer<typeof projection>
function describe(data: Data) {
  return (
    [
      ...data.rules.map(r => 'Approved minimum $' + r.dollars + ' · ' + r.id),
      ...data.quotes.map(q => 'Observed $' + q.dollars + (q.free ? ' free' : ' paid') + ' · Reverify · ' + q.id),
      ...data.assertions.map(
        a =>
          'User assertion $' +
          a.dollars +
          ' · Provisional · Reverify · ' +
          a.id +
          (a.predecessor ? ' replaces ' + a.predecessor : ''),
      ),
      ...data.intent.map(i => 'Test intent only · ' + i.id + (i.match ? ' matches ' + i.match : '')),
    ].join('\n') || 'No matching evidence in this project.'
  )
}

export function compare(data: Data, args: z.infer<typeof boundary>) {
  const [rule, other] = data.rules
  if (!rule || other || rule.id !== args.requirement || args.at !== rule.dollars || args.below !== args.at - 1) return
  if (
    !data.quotes.length ||
    data.quotes.length !== args.observations.length ||
    !data.quotes.every((q, i) => args.observations[i] === q.id)
  )
    return
  const plan = 'Boundary plan: $' + args.below + ' paid, $' + args.at + ' free.'
  const differences = data.quotes.filter(q => {
    const expectedFree = q.dollars >= args.at
    return q.free !== expectedFree
  })
  return [
    plan,
    ...differences.map(q => 'Potential discrepancy at $' + q.dollars + ' · ' + q.id),
    'Recheck in a fresh Journey. No execution verdict.',
  ].join('\n')
}

export function memoryTools(project: string) {
  return {
    lookup: {
      name: 'read_project_memory',
      kind: 'read' as const,
      description:
        'Compare reviewed minimums, observed quotes and saved test intent for a feature in the current project.',
      schema: lookup,
      parameters: parameters({
        feature: { type: 'string', enum: ['Free shipping'] },
        purpose: { type: 'string', enum: ['compare'] },
      }),
      projection,
      async run(args: z.infer<typeof lookup>) {
        const evidence = await read(project, args.feature)
        if (evidence) return { text: describe(evidence), records: [], evidence }
      },
    },
    boundary: {
      name: 'check_project_boundary',
      kind: 'read' as const,
      description:
        'Validate proposed whole-dollar boundaries against current approved and observed sources. No execution.',
      schema: boundary,
      parameters: parameters({
        requirement: { type: 'string' },
        observations: { type: 'array', items: { type: 'string' } },
        below: { type: 'integer' },
        at: { type: 'integer' },
      }),
      async run(args: z.infer<typeof boundary>) {
        const evidence = await read(project, lookup.shape.feature.value)
        const text = evidence && compare(evidence, args)
        if (text) return { text, records: [] }
      },
    },
  }
}
