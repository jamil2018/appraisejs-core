import { afterEach, expect, it, vi } from 'vitest'
import { chatReplySelectionSchema } from '@/lib/conversation/reply-selection'
import { readChatGptJourneyModelOptions, bindChatGptJourneySender } from './chatgpt-journey-sender'

const auth = vi.hoisted(() => ({ read: vi.fn(async () => 'fixture-token'), generation: 0 }))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => true,
  chatGptConnection: {
    readLookupProfile: async () => ({ key: 'fixture' }),
    readLookupAccessToken: auth.read,
    get generation() {
      return auth.generation
    },
  },
}))
afterEach(() => {
  vi.unstubAllGlobals()
  auth.read.mockClear()
  vi.useRealTimers()
})

it.each([
  {
    models: [
      { slug: 'gpt-7-sol', visibility: 'list' },
      { slug: 'gpt-7-hidden', visibility: 'hidden' },
      { slug: 'gpt-7-audio', visibility: 'list' },
    ],
  },
  { data: [{ id: 'gpt-7-sol' }, { id: 'gpt-7-sol' }, { id: 'gpt-7-realtime-preview' }, { id: 'other' }] },
])('offers newly listed text models and rechecks the exact choice before dispatch', async catalog => {
  const transport = vi.fn().mockImplementation(async () => Response.json(catalog))
  vi.stubGlobal('fetch', transport)
  expect(await readChatGptJourneyModelOptions()).toEqual([{ value: 'gpt-7-sol', label: 'GPT-7 Sol' }])
  expect(chatReplySelectionSchema.safeParse({ provider: 'CHATGPT', model: 'gpt-7-sol' }).success).toBe(true)
  expect(chatReplySelectionSchema.safeParse({ provider: 'CHATGPT', model: 'gpt-7-audio' }).success).toBe(false)
  await expect(bindChatGptJourneySender('fixture', 'gpt-7-hidden')).rejects.toThrow('unavailable')
  expect(transport).toHaveBeenCalledTimes(2)
})

function chatGptFixture() {
  const scope = { journeyId: 'journey', targetProjectId: 'project', model: 'gpt-7-sol' }
  const requests: object[] = []
  const catalog = vi.fn(() => Response.json({ data: [{ id: scope.model }] }))
  const transport = vi.fn(async (url: string, init: RequestInit) => {
    if (!url.endsWith('/responses')) return catalog()
    requests.push(JSON.parse(String(init.body)))
    const frames = [
      { type: 'response.output_text.delta', delta: '{' },
      { type: 'response.output_text.delta', delta: '}' },
      {
        type: 'response.completed',
        response: {
          status: 'completed',
          id: 'reply',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{}' }] }],
        },
      },
    ]
    return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  vi.stubGlobal('fetch', transport)
  return {
    requests,
    catalog,
    bind: (journeyId = scope.journeyId) => bindChatGptJourneySender('fixture', scope.model, { ...scope, journeyId }),
  }
}

it('sends an explicit Journey effort and leaves the default unset', async () => {
  const f = chatGptFixture()
  const sender = await bindChatGptJourneySender('fixture', 'gpt-7-sol', undefined, 'medium')
  await sender.run('Check', undefined, new AbortController().signal)
  expect(f.requests[0]).toMatchObject({ reasoning: { effort: 'medium' } })
  await (await f.bind()).run('Check', undefined, new AbortController().signal)
  expect(f.requests[1]).not.toHaveProperty('reasoning')
})

it('reuses verified model availability across isolated assignments and reports actual stream events', async () => {
  const f = chatGptFixture()
  for (const role of ['scout', 'designer']) {
    const sender = await f.bind()
    const events = vi.fn()
    sender.assertCurrentAccount()
    sender.assertCurrentAccount()
    await expect(sender.run(role, undefined, new AbortController().signal, events)).resolves.toBe('{}')
    expect(events.mock.calls.map(([kind]) => kind)).toEqual([
      'VERIFYING_ACCOUNT',
      ...(role === 'designer' ? ['RUNTIME_REUSED'] : []),
      'SENDING_REQUEST',
      'REQUEST_SENT',
      'RESPONSE_STARTED',
    ])
  }
  expect(auth.read).toHaveBeenCalledTimes(7)
  expect(f.catalog).toHaveBeenCalledOnce()
  expect(f.requests).toHaveLength(2)
  expect(f.requests[1]).toMatchObject({ store: false, input: [{ role: 'user', content: 'designer' }] })
  expect(f.requests[1]).not.toHaveProperty('previous_response_id')
  await f.bind('other')
  expect(f.catalog).toHaveBeenCalledTimes(2)
})

it('sends each complete Journey assignment through fresh HTTP, including schema-bound work', async () => {
  const f = chatGptFixture()
  const schema = {
    type: 'object',
    properties: { result: { type: 'string' } },
    required: ['result'],
    additionalProperties: false,
  }
  const first = await f.bind()
  await expect(first.run('Full analyzer assignment', undefined, new AbortController().signal)).resolves.toBe('{}')
  const second = await f.bind()
  await expect(second.run('Full designer assignment', schema, new AbortController().signal)).resolves.toBe('{}')
  expect(f.requests).toHaveLength(2)
  expect(f.requests[0]).toMatchObject({
    store: false,
    stream: true,
    input: [{ role: 'user', content: 'Full analyzer assignment' }],
  })
  expect(f.requests[1]).toMatchObject({
    store: false,
    stream: true,
    input: [{ role: 'user', content: 'Full designer assignment' }],
    text: { format: { type: 'json_schema' } },
  })
  for (const request of f.requests) expect(request).not.toHaveProperty('previous_response_id')
})

it('keeps an interrupted HTTP reply unconfirmed and never replays its assignment', async () => {
  const requests: object[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.endsWith('/responses')) return Response.json({ data: [{ id: 'gpt-7-sol' }] })
    requests.push(JSON.parse(String(init.body)))
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"{"}\n\n'))
        queueMicrotask(() => controller.error(new Error('connection lost')))
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  })
  const sender = await bindChatGptJourneySender('fixture', 'gpt-7-sol')
  await expect(sender.run('Full assignment', undefined, new AbortController().signal)).rejects.toThrow(
    'connection lost',
  )
  expect(sender.requestEnded()).toBe(false)
  await expect(sender.run('Full assignment', undefined, new AbortController().signal)).rejects.toThrow('already used')
  expect(requests).toHaveLength(1)
})

it('rechecks after idle expiry or sign-in changes and blocks a stale assignment before sending', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const f = chatGptFixture()
  const old = await f.bind()
  auth.generation++
  expect(() => old.assertCurrentAccount()).toThrow('Reconnect')
  await f.bind()
  vi.setSystemTime(Date.now() + 180001)
  const current = await f.bind()
  expect(f.catalog).toHaveBeenCalledTimes(3)
  auth.read.mockResolvedValueOnce('rotated-fixture')
  await expect(current.run('proposal', undefined, new AbortController().signal)).rejects.toThrow('Reconnect')
  expect(f.requests).toHaveLength(0)
})

it('shares the agent’s updates while ChatGPT works, whether or not the reply follows a schema', async () => {
  const update = 'The brief leaves out blank searches.'
  const reply = (texts: string[]) => {
    const frames = [
      ...texts.flatMap(text =>
        (text.match(/[^]{1,9}/g) ?? []).map(delta => ({ type: 'response.output_text.delta', delta })),
      ),
      {
        type: 'response.completed',
        response: {
          status: 'completed',
          id: 'reply',
          output: texts.map(text => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })),
        },
      },
    ]
    return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  const requests: Array<{ instructions: string; text?: { format: { schema: { required: string[] } } } }> = []
  let texts: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.endsWith('/responses')) return Response.json({ data: [{ id: 'gpt-7-sol' }] })
    requests.push(JSON.parse(String(init.body)))
    return reply(texts)
  })
  const schema = {
    type: 'object',
    properties: { a: { type: 'integer' } },
    required: ['a'],
    additionalProperties: false,
  }
  const send = async (replies: string[], outputSchema?: object) => {
    texts = replies
    const report = vi.fn()
    const sender = await bindChatGptJourneySender('fixture', 'gpt-7-sol')
    const proposal = await sender.run('Check', outputSchema, new AbortController().signal, report)
    return { proposal, said: report.mock.calls.flatMap(([event]) => (typeof event === 'string' ? [] : [event.text])) }
  }
  const marked = `[Journey update]${update}[/Journey update]`

  expect(await send([marked + '\n{"a":1}'])).toEqual({ proposal: '{"a":1}', said: [update] })
  expect(await send([marked, '{"a":1}'])).toEqual({ proposal: '{"a":1}', said: [update] })
  expect(await send([JSON.stringify({ journeyUpdates: [update], a: 1 })], schema)).toEqual({
    proposal: '{"a":1}',
    said: [update],
  })
  expect(requests[2].text?.format.schema.required).toEqual(['journeyUpdates', 'a'])
  await expect(send(['{"a":1}', '{"a":2}'])).rejects.toThrow('one Journey proposal')
})
