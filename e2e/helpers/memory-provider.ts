// Transport double in the disposable copy only. No Prisma, access to the shop, prior calls or expected amounts.
const key = 'a'.repeat(64)
export const isChatGptReviewMode = () => false
export const isChatGptConnectionSupported = () => true
export const chatGptConnection = {
  readLookupProfile: async () => ({ key, account: 'Synthetic engineer' }),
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
function ordinary(items: Item[], instructions: string) {
  const content = items.at(-1)?.content ?? ''
  if (instructions.includes('capture_chat_facts') && content.startsWith('Atlas supports')) {
    const fact = (property: string, value: string, kind = 'ASSERTION') => ({
      kind,
      subject: 'Authentication',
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
  const output = [response(body.input, body.instructions)]
  if (!body.instructions.includes('read_project_memory'))
    console.info('Ordinary Chat fixture', JSON.stringify({ input: body.input, output }))
  return new Response(
    'data: ' +
      JSON.stringify({ type: 'response.completed', response: { id: 'trial', status: 'completed', output } }) +
      '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}
