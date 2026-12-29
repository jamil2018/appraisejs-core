import { scriptedCapture } from './memory-corpus'
// Transport double in the disposable copy only. No Prisma, access to the shop, prior calls or expected amounts.
const key = 'a'.repeat(64)
export const isChatGptReviewMode = () => false
export const isChatGptConnectionSupported = () => !process.env.APPRAISE_E2E_MEMORY_OFFLINE
export const chatGptConnection = {
  readLookupProfile: async () =>
    process.env.APPRAISE_E2E_MEMORY_OFFLINE ? undefined : { key, account: 'Synthetic engineer' },
  readLookupAccessToken: async (account: string) => (account === key ? 'fixture' : undefined),
}
export async function openResponseTurn() {
  return undefined
}
type Item = { role?: string; content?: string; call_id?: string; output?: string }
type Field = {
  id: string
  group: string
  value: string
  subject: string
  property: string
  kind: string
  status: string
  mode: string
  route: string
}
function call(name: string, args: object) {
  return { type: 'function_call', name, arguments: JSON.stringify(args), call_id: name }
}
const text = (content: string) => ({
  type: 'message',
  role: 'assistant',
  content: [{ type: 'output_text', text: content }],
})
function proposal(question: string, entries: Field[]) {
  const words = new Set(question.toLowerCase().split(/[^a-z]+/))
  if (words.has('invitation') && words.has('may'))
    return call('propose_project_memory', {
      kind: 'INFERENCE',
      subject: 'Authentication',
      property: 'Invitation',
      value: 'Invitation may be required',
      sourceId: '',
      predecessor: '',
    })
  if (words.has('sso') && words.has('approved'))
    return call('propose_project_memory', {
      kind: 'ASSERTION',
      subject: 'Authentication',
      property: 'SSO eligibility',
      value: 'Organization-approved users only',
      sourceId: '',
      predecessor: '',
    })
  const criteria = entries.filter(
    e => e.kind === 'REQUIREMENT' && e.status === 'ESTABLISHED' && e.mode === 'DIRECT' && e.value.includes('$'),
  )
  if (criteria.length !== 1) return text('Ask for a reviewed expectation.')
  const amount = Number(criteria[0].value.match(/\$(\d+)/)?.[1])
  if (!amount) return text('Ask for a reviewed expectation.')
  return call('draft_memory_checks', {
    basis: [criteria[0].id],
    checks: ['Expect paid shipping at $' + (amount - 1), 'Expect free shipping at $' + amount],
  })
}
function requestedTools(discovery: string) {
  const available = JSON.parse(discovery).available
  if (!available.includes('read_project_memory') || available.length !== 3) throw Error('Unexpected tool grant')
  return available
}
// Synthetic outputs for the two correction scenarios. The transport cannot read the ledger.
// Emit the optional relation fields only when the actual schema advertises them.
function correctionExample(content: string, typed: boolean) {
  const grounded = process.env.APPRAISE_E2E_GROUNDED_CORRECTIONS === '1'
  const route = content.includes('/catalog') ? '/catalog' : '/exports'
  const fact = (
    subject: string,
    property: string,
    value: string,
    relation = 'NEW',
    anchor = '',
    kind = 'ASSERTION',
  ) => ({
    subject,
    property,
    value,
    kind,
    route,
    ...(typed ? { relation, anchor } : {}),
  })
  if (content.startsWith('On /catalog, products'))
    return [
      fact('products', 'publication', 'products remain hidden until a curator publishes them'),
      fact('filters', 'retention', 'Filters preserve selected categories when sorting changes'),
      fact('collections', 'exclusion', 'Archived collections never appear in browse results'),
      fact('badge', 'region', 'Regional availability might control the preview badge', 'NEW', '', 'INFERENCE'),
    ]
  if (content.startsWith('Correction for /catalog:'))
    return [
      fact(
        'Archive',
        'Curator access',
        'archived collections now appear only to curators',
        'EXCEPTION',
        'archived collections',
      ),
      fact('Public visitors', 'Visibility', 'Public visitors still cannot see archived collections', 'COMPLEMENT'),
      fact('Regional badge', 'Access', 'The preview badge may depend on region', 'NEW', '', 'INFERENCE'),
    ]
  if (content.startsWith('We changed the catalogue'))
    return [
      fact(
        'Archivedcollections',
        'Visibility',
        'Archived collections now appear only to curator accounts',
        'CORRECTION',
        'Archived collections',
      ),
      fact('Publicvisitors', 'Visibility', 'every public visitor still sees no archived collections', 'COMPLEMENT'),
      fact('Blanketexclusion', 'Status', 'Our previous blanket exclusion rule is obsolete', 'COMPLEMENT'),
      // Extra fabricated sibling must be rejected without discarding C.
      ...(grounded ? [] : [fact('Archive', 'Extra', 'Everyone can restore collections')]),
    ]
  if (content.startsWith('Only appointed editors'))
    return [
      fact(
        'Archivedcollections',
        'Visibility',
        'Only appointed editors may open retired groups',
        'CORRECTION',
        'retired groups',
      ),
    ]
  if (content.startsWith('On /catalog, selected categories now'))
    return [
      fact(
        'Category settings',
        'State',
        grounded ? 'selected categories now reset whenever the sorting changes' : 'selection cleared on sort',
        'CORRECTION',
        'selected categories',
      ),
    ]
  if (content.startsWith('In /catalog, sorting changes'))
    return [fact('List behavior', 'Changes', 'sorting changes clear selected categories', 'NEW')]
  return reportExample(content, fact)
}
function reportExample(
  content: string,
  fact: (subject: string, property: string, value: string, relation?: string, anchor?: string) => object,
) {
  if (content.startsWith('Billing exports require'))
    return [fact('Billing exports', 'Visibility', 'Billing exports require managers')]
  if (content.startsWith('Billing exports are'))
    return [fact('Archivedcollections', 'Visibility', 'Billing exports are public', 'CORRECTION', 'Billing exports')]
  if (content.startsWith('On /exports,')) return [fact('reports', 'duration', 'expire after thirty days')]
  if (content.startsWith('For /exports,'))
    return [
      fact(
        'Scheduledreports',
        'Duration',
        'scheduled reports expire after seven days',
        'CORRECTION',
        'scheduled reports',
      ),
    ]
  if (content.startsWith('Revised /exports:'))
    return [fact('reports', 'duration', 'Scheduled reports expire after one day.', 'CORRECTION', 'Scheduled reports')]
  if (content.startsWith('New on /exports'))
    return [
      fact('Scheduled reports', 'Format', 'scheduled reports can be downloaded as PDF', 'COMPLEMENT'),
      fact('status', 'duration', 'Delivery reports expire after seven days', 'CORRECTION', 'Delivery reports'),
    ]
}
function correct(body: {
  input: Item[]
  tools?: { tools: { name: string; parameters: { properties: { facts: { items: { properties: object } } } } }[] }[]
}) {
  const capture = body.tools?.flatMap(group => group.tools).find(t => t.name === 'capture_chat_facts')
  const content = body.input.find(i => i.role === 'user')?.content ?? ''
  const facts = correctionExample(
    content,
    !!capture && 'relation' in capture.parameters.properties.facts.items.properties,
  )
  if (!facts) return
  if (content.startsWith('For /exports,') && !body.input.some(i => i.call_id === 'discover_tools'))
    return call('discover_tools', { categories: ['workspace'] })
  return capture
    ? call('capture_chat_facts', { reply: 'Product details received.', facts })
    : text('Product details received.')
}

function ordinary(items: Item[], instructions: string) {
  const content = items.at(-1)?.content ?? ''
  const facts = scriptedCapture(content)
  if (facts?.length && instructions.includes('capture_chat_facts'))
    return call('capture_chat_facts', { reply: 'Notes received.', facts })
  if (instructions.includes('capture_chat_facts') && content.startsWith('Atlas supports')) {
    const fact = (property: string, value: string, kind = 'ASSERTION') => ({
      kind,
      subject: 'Authentication',
      relation: 'NEW',
      anchor: '',
      property,
      value,
      route: '',
    })
    return call('capture_chat_facts', {
      reply: 'Atlas sign-in details received.',
      facts: [
        fact('Local sign-in', 'email and password'),
        fact('Federation', 'OAuth'),
        fact('SSO eligibility', 'organization-approved users only'),
        fact('Invitation', 'Invitations may expire', 'INFERENCE'),
      ],
    })
  }
  return text('Message received.')
}
function response(items: Item[], instructions: string) {
  if (!instructions.includes('read_project_memory')) return ordinary(items, instructions)
  const output = (name: string) => items.find(i => i.call_id === name && i.output)?.output
  const discovery = output('discover_tools')
  if (!discovery) return call('discover_tools', { categories: ['workspace'] })
  const available = requestedTools(discovery)
  const receipt = output('read_project_memory')
  if (!receipt) return call('read_project_memory', { purpose: 'design', subject: '*' })
  if (output('propose_project_memory') || output('draft_memory_checks')) return text('Review locally.')
  const entries: Field[] = JSON.parse(receipt).data.entries
  const question = items.find(i => i.role === 'user')?.content ?? ''
  const next = proposal(question, entries)
  console.info('Memory receipt', JSON.stringify({ question, available, entries, next }))
  return next
}
export async function transport(url: string, init?: RequestInit) {
  if (url.endsWith('/models')) return Response.json({ data: [{ id: 'gpt-6.1-sol' }] })
  if (!url.endsWith('/responses')) throw Error('Unexpected transport')
  const body = JSON.parse(String(init?.body))
  const output = [correct(body) ?? response(body.input, body.instructions)]
  if (!body.instructions.includes('read_project_memory'))
    console.info('Ordinary Chat fixture', JSON.stringify({ input: body.input, output }))
  return new Response(
    'data: ' +
      JSON.stringify({ type: 'response.completed', response: { id: 'trial', status: 'completed', output } }) +
      '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}
