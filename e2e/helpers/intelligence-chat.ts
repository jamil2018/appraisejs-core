// Only imported inside the disposable browser app. No model or account network requests.
const key = 'a'.repeat(64)
export const isChatGptReviewMode = () => false
export const isChatGptConnectionSupported = () => true
export const chatGptConnection = {
  readLookupProfile: async () => ({ key, label: 'Controlled fixture', selected: true }),
  readLookupAccessToken: async (account: string) => (account === key ? 'fixture' : undefined),
}
export async function openResponseTurn() {
  return undefined
}

type Item = { role?: string; content?: string; name?: string }
function toolForMessage(latest: string) {
  const search = latest.match(/^Find saved scenarios for (.+)$/)
  if (search)
    return {
      category: 'workspace',
      name: 'find_saved_workspace_records',
      args: { kind: 'TEST_CASE', query: search[1] },
    }
  const journey = latest.match(/^What did Journey (qjy_[a-f0-9-]+) observe\?$/)
  if (journey) return { category: 'journeys', name: 'read_saved_journey_progress', args: { journeyId: journey[1] } }
  if (latest === 'Where can I inspect my requirements?')
    return { category: 'workspace', name: 'open_workspace_collection', args: { area: 'knowledge' } }
}

function response(input: Item[], tools: boolean) {
  const messages = input.filter(item => item.role === 'user').map(item => item.content ?? '')
  const tool = tools && toolForMessage(messages.at(-1) ?? '')
  if (tool && !input.some(item => item.name === tool.name)) {
    const discovered = input.some(item => item.name === 'discover_tools')
    const name = discovered ? tool.name : 'discover_tools'
    return {
      type: 'function_call',
      name,
      call_id: name,
      arguments: JSON.stringify(discovered ? tool.args : { categories: [tool.category] }),
    }
  }
  // A stateless probe of user turns actually supplied by Appraise. Never read a project, fixture or prior call.
  const amounts = messages.flatMap(line => line.match(/\$\d+/g) ?? [])
  const threshold = amounts.at(-1)
  const text = !tools
    ? 'Shipping checks'
    : threshold
      ? 'User amounts in order ' +
        amounts.join(', ') +
        '. Compare $' +
        (Number(threshold.slice(1)) - 1) +
        ' with ' +
        threshold +
        '.'
      : 'No user amount supplied. Confirm the requirement.'
  return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
}

export async function transport(url: string, init?: RequestInit) {
  if (url.endsWith('/models')) return Response.json({ data: [{ id: 'gpt-6.1-sol' }] })
  if (!url.endsWith('/responses')) throw Error('Unexpected provider request')
  const body = JSON.parse(String(init?.body))
  if (body.tools) auditRequest('chat', JSON.stringify(body.input))
  const output = [response(body.input, !!body.tools)]
  return new Response(
    'data: ' +
      JSON.stringify({
        type: 'response.completed',
        response: { id: 'controlled', status: 'completed', output },
      }) +
      '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}

// Inspect only synthetic markers. This diagnostic never changes provider responses or logs request bodies.
export function auditRequest(surface: string, input: string) {
  console.warn(
    'Knowledge probe',
    JSON.stringify({
      surface,
      role: input.match(/"role"\s*:\s*"([A-Z_]+)"/)?.[1],
      amounts: [...new Set(input.match(/\$[0-9]+/g) ?? [])],
      manualCase: input.includes('Grove'),
      caseReference: input.includes('TEST_CASE'),
      observedHeading: input.includes('Explore'),
      verification: input.includes('verificationId'),
    }),
  )
}
