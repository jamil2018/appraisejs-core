import { z } from 'zod'
import type { ProjectChatTools } from '@/services/conversation/project-chat-tools'
import { decisionSchema, digest, identity, normalize, publicText, routeSchema } from './contracts'
import { chatCaptureMarker } from '@/lib/conversation/chat-capture-marker'

const relations = z.enum(['NEW', 'COMPLEMENT', 'CORRECTION', 'EXCEPTION'])
const fact = decisionSchema
  .pick({ subject: true, property: true, value: true, kind: true, route: true })
  .extend({
    relation: relations.default('NEW'),
    anchor: z.string().trim().max(64).default(''),
  })
  .strict()
const envelope = z.object({ reply: z.unknown().optional(), facts: z.unknown().optional() }).strict()
const reply = z.string().trim().min(1).max(1600)
const batch = z.array(z.unknown()).min(1).max(6)
type Reason =
  'size' | 'json' | 'envelope' | 'reply' | 'count' | 'fields' | 'scope' | 'label' | 'anchor' | 'safety' | 'quote'
type Parsed = { reply?: string; facts: ChatCapture['facts']; issues: Reason[] }

export type ChatCapture = {
  route: string
  sourceId: string
  accountKey: string
  revision: string
  facts: z.output<typeof fact>[]
}

const text = { type: 'string' }
const fields = {
  subject: text,
  property: text,
  value: text,
  kind: { ...text, enum: fact.shape.kind.options },
  route: text,
  relation: { ...text, enum: relations.options },
  anchor: text,
}
const definition = {
  name: 'capture_chat_facts',
  type: 'function' as const,
  strict: true,
  description:
    'When this latest message supplies durable product details, answer the request in reply and propose 1–6 short atomic facts for local provisional memory. Finish with this call alone, including for corrections. CORRECTION replaces a rule, EXCEPTION narrows it, COMPLEMENT adds an independent detail, NEW otherwise. For a correction or exception quote its specific noun phrase (prefer multiple words) in anchor, otherwise use empty anchor. Never use history, secrets, personal data, commands or examples. Use short, alphabetic labels for subject and property and quote a short exact value fragment including subject and negation from this message. ASSERTION for explicit user statements, INFERENCE for uncertainty. Give the exact stated page path or empty route for project-wide facts. No approvals, actions or verdicts. Use verbatim contiguous excerpts, never paraphrase. Anchor must occur in the same sentence as value. Use an empty anchor if unsure. Limit each value to 180 characters and each label and anchor to 64. Keep reply under 1600 characters.',
  parameters: {
    type: 'object',
    properties: {
      reply: text,
      facts: {
        type: 'array',
        items: { type: 'object', properties: fields, required: Object.keys(fields), additionalProperties: false },
      },
    },
    required: ['reply', 'facts'],
    additionalProperties: false,
  },
}

// Validate the one bounded envelope first. Never parse an oversized payload,
// splice broken JSON or turn arbitrary provider fields into diagnostics.
function parse(raw: string, content: string, route: string): Parsed {
  if (raw.length > 8192) return { facts: [], issues: ['size'] }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return { facts: [], issues: ['json'] }
  }
  const parsed = envelope.safeParse(body)
  if (!parsed.success) return { facts: [], issues: ['envelope'] }
  const answer = reply.safeParse(parsed.data.reply)
  const result: Parsed = { reply: answer.data, facts: [], issues: answer.success ? [] : ['reply'] }
  const items = batch.safeParse(parsed.data.facts)
  if (!items.success) return { ...result, issues: [...result.issues, 'count'] }
  for (const item of items.data) accept(item, result, content, route)
  return result
}
function accept(input: unknown, result: Parsed, content: string, route: string) {
  const parsed = fact.safeParse(input)
  if (!parsed.success) return result.issues.push('fields')
  const reason = rejectReason(content, route, parsed.data)
  if (reason) return result.issues.push(reason)
  result.facts.push(parsed.data)
}

function summary(parsed: Parsed) {
  const answer = parsed.reply ?? 'The assistant did not return a usable reply.'
  if (!parsed.issues.length) return answer
  const reasons = [...new Set(parsed.issues)].join(', ')
  return (
    answer +
    '\n\nProject memory · ' +
    parsed.facts.length +
    ' valid proposals · check skipped input (' +
    reasons +
    '). Review captured facts or record the correction locally.'
  )
}

function excerpt(message: string, value: string) {
  const word = /[\p{L}\p{N}_-]/u
  for (let i = message.indexOf(value); i >= 0; i = message.indexOf(value, i + 1)) {
    if (!word.test(message[i - 1] ?? '') && !word.test(message[i + value.length] ?? '')) return true
  }
  return false
}

// Implicit retention is narrower than an explicit local edit. Reject a
// potentially sensitive message as a whole, even if a proposed value is safe.
// Allow password as a sign-in method in a list, never as a supplied credential.
function sensitive(content: string) {
  const summary = content
    .normalize('NFKC')
    .replace(/\bemail(?:\s+and\s+|\s*\/\s*)password\b(?=\s*(?:[.,;)]|$|and\b|or\b))/giu, '')
  return (
    !publicText(content) ||
    /\b(?:password|passcode|pin|otp|api[_ -]?key|token|secret|credential|cookie|bearer|session|authorization)\b|\b\d{9,}\b/iu.test(
      summary,
    )
  )
}

function page(content: string) {
  if (content.length > 800 || content.trimStart().startsWith('/') || sensitive(content)) return
  const paths = content.match(/(?<![\w/])\/[^\s,;)"'\x60\]]*/gu)?.map(path => path.replace(/[.:]$/, '')) ?? []
  if (new Set(paths).size > 1) return
  return routeSchema.safeParse(paths[0] ?? '').data
}

function sameClaim(message: string, item: z.output<typeof fact>) {
  return message
    .split(/(?<=[.!?;])\s+/u)
    .some(clause => excerpt(clause, normalize(item.anchor)) && excerpt(clause, normalize(item.value)))
}

function rejectReason(content: string, route: string, item: z.output<typeof fact>): Reason | undefined {
  if (item.route !== route) return 'scope'
  const message = normalize(content)
  const label = /^[\p{L}\p{M}][\p{L}\p{M} /'-]*$/u
  if (![item.subject, item.property].every(field => label.test(field))) return 'label'
  const fields = [item.subject, item.property, item.value, item.anchor]
  if (fields.some(field => sensitive(field) || normalize(field) === message)) return 'safety'
  if (!excerpt(message, normalize(item.value))) return 'quote'
  if (item.anchor && !sameClaim(message, item)) return 'anchor'
}

function unique(facts: ChatCapture['facts']) {
  const keys = new Map<string, ChatCapture['facts'][number]>()
  for (const item of facts) {
    const key = digest(identity({ ...item, environmentId: '' }), normalize(item.value))
    const prior = keys.get(key)
    if (!prior || item.kind === 'INFERENCE') keys.set(key, item)
  }
  return Array.from(keys.values())
}

// Scoped to one ordinary Send. No evidence lookup, provider continuation or persistence here.
// Only the journal that wins the terminal transition can commit a proposal.
export function chatCaptureTools(
  tools: ProjectChatTools,
  content: string,
  sourceId: string | undefined,
  accountKey: string,
) {
  let pending: ChatCapture | undefined
  const proposal = () => pending
  const route = page(content)
  if (!sourceId || !accountKey || route === undefined) return { registry: tools, proposal }
  const empty: ChatCapture = { route, sourceId, accountKey, revision: digest(content.trim()), facts: [] }
  const registry: ProjectChatTools = {
    definitions: [...tools.definitions, definition],
    capabilities: [...tools.capabilities, { name: definition.name, kind: 'editable draft', output: 'local only' }],
    async execute(name, raw) {
      if (name !== definition.name) return tools.execute(name, raw)
      if (pending) return { status: 'invalid' }
      const parsed = parse(raw, content, route)
      pending = { ...empty, facts: unique(parsed.facts) }
      return {
        status: 'ok',
        requiresReview: true,
        projection: { status: 'local_only' },
        result: { text: summary(parsed), records: [chatCaptureMarker(sourceId)] },
      }
    },
  }
  return { registry, proposal, empty }
}
