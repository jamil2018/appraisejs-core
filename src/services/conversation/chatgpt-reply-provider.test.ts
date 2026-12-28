import { expect, it, vi } from 'vitest'
import { chatCaptureTools } from '../project-memory/chat-capture'

import { bindChatGptPlainReply, createChatGptReplyProvider } from './chatgpt-reply-provider'

const catalog = () => Response.json({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] })
const terminal = (output: unknown[]) =>
  new Response(
    `data: ${JSON.stringify({
      type: 'response.completed',
      response: { id: 'fixture-response', status: 'completed', output },
    })}\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
const reply = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixture answer.' }] }

it('makes no request until an account authorizes the reply', async () => {
  const transport = vi.fn<typeof fetch>()
  const send = createChatGptReplyProvider(async () => undefined, transport)
  await expect(send('Draft', new AbortController().signal)).resolves.toEqual({ status: 'connect' })
  expect(transport).not.toHaveBeenCalled()
})

it('sends only the approved message to the listed model and reads a terminal text reply', async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (url === 'https://api.openai.com/v1/models') return catalog()
    const body = JSON.parse(String(init?.body))
    const allowedFields = ['model', 'store', 'stream', 'instructions', 'input']
    if (
      url !== 'https://api.openai.com/v1/responses' ||
      init?.method !== 'POST' ||
      body.store !== false ||
      body.stream !== true ||
      !Array.isArray(body.input) ||
      Object.keys(body).some(key => !allowedFields.includes(key))
    ) {
      return Response.json({ error: { code: 'subscription_sharing_unsupported_capability' } }, { status: 400 })
    }
    return terminal([reply])
  })
  const send = createChatGptReplyProvider(async () => 'fixture-marker', transport)
  await expect(send('Draft', new AbortController().signal)).resolves.toEqual({
    status: 'completed',
    text: 'Fixture answer.',
  })
  expect(transport.mock.calls.map(([url]) => url)).toEqual([
    'https://api.openai.com/v1/models',
    'https://api.openai.com/v1/responses',
  ])
  const beforeSend = transport.mock.calls[1]![1]!
  expect(beforeSend.redirect).toBe('error')
  expect(JSON.parse(String(beforeSend.body))).toEqual({
    model: 'gpt-6.2-sol',
    store: false,
    stream: true,
    instructions: 'Help the user plan software tests. You do not have access to their project or tools.',
    input: [{ role: 'user', content: 'Draft' }],
  })
})

it('does not dispatch after the selected account changed', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(catalog())
  const read = vi
    .fn<() => Promise<string | undefined>>()
    .mockResolvedValueOnce('fixture-first')
    .mockResolvedValueOnce(undefined)
  const send = createChatGptReplyProvider(read, transport)
  await expect(send('Draft', new AbortController().signal)).resolves.toEqual({ status: 'connect' })
  expect(transport).toHaveBeenCalledTimes(1)
})

it('rejects tools in a reply even if text was also returned', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(terminal([reply, { type: 'function_call' }]))
  const send = createChatGptReplyProvider(async () => 'fixture-marker', transport)
  await expect(send('Draft', new AbortController().signal)).resolves.toEqual({ status: 'unconfirmed' })
})

it('does not substitute another listed ChatGPT model for the exact selected model', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(catalog())
  await expect(
    bindChatGptPlainReply(async () => 'fixture', new AbortController().signal, 'gpt-6.1-sol', transport),
  ).resolves.toEqual({ status: 'model_unavailable' })
  expect(transport).toHaveBeenCalledTimes(1)
})

it('explains a refused request once, without repeating it or quoting OpenAI', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(Response.json({ error: { message: 'Limit for org-private reached' } }, { status: 429 }))
  const send = createChatGptReplyProvider(async () => 'fixture', transport)
  await expect(send('Draft', new AbortController().signal)).rejects.toMatchObject({
    refused: true,
    message: 'ChatGPT is limiting requests right now. Wait before trying again, or check ChatGPT Settings → Usage.',
  })
  expect(transport).toHaveBeenCalledTimes(2)
})

it('retains the local reply length cap and forwards the same deadline to the provider', async () => {
  const signal = AbortSignal.timeout(45_000)
  const longMessage = { ...reply, content: [{ type: 'output_text', text: 'a'.repeat(8200) }] }
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(terminal([longMessage]))
  const send = createChatGptReplyProvider(async () => 'fixture', transport)
  await expect(send('Draft', signal)).resolves.toEqual({ status: 'completed', text: 'a'.repeat(7900) })
  expect(transport.mock.calls[1][1]?.signal).toBe(signal)
})

it('cancels consumption beyond the stream byte limit and does not retry an unknown outcome', async () => {
  const cancel = vi.fn()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(256 * 1024 + 1))
    },
    cancel,
  })
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
  const send = createChatGptReplyProvider(async () => 'fixture', transport)
  await expect(send('Draft', new AbortController().signal)).rejects.toThrow('exceeded the read limit')
  expect(transport).toHaveBeenCalledTimes(2)
  expect(cancel).toHaveBeenCalledOnce()
})

it('reuses only current ChatGPT model IDs and revalidates authorization on a warm send', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(terminal([reply]))
    .mockResolvedValueOnce(catalog())
  let account = 'first'
  const bind = () => bindChatGptPlainReply(async () => account, new AbortController().signal, 'gpt-6.2-sol', transport)
  const first = await bind()
  if (first.status !== 'ready') throw Error('missing model')
  await first.send('hello', new AbortController().signal)
  const second = await bind()
  if (second.status !== 'ready') throw Error('missing cached model')
  expect(transport).toHaveBeenCalledTimes(2)
  account = 'second'
  await expect(second.send('blocked', new AbortController().signal)).resolves.toEqual({ status: 'connect' })
  expect((await bind()).status).toBe('ready')
  expect(transport).toHaveBeenCalledTimes(3)
})

it('shares verified picker models with Chat and withholds unconfirmed tool prose', async () => {
  const mixed = new Response(
    `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'I have already changed the project.' })}\n\n` +
      `data: ${JSON.stringify({
        type: 'response.completed',
        response: { id: 'mixed', status: 'completed', output: [reply, { type: 'function_call' }] },
      })}\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(mixed)
  vi.stubGlobal('fetch', transport)
  try {
    const { primeChatGptChatModels } = await import('./chatgpt-reply-provider')
    primeChatGptChatModels('picker-fixture', new Set(['gpt-6.2-sol']))
    const bound = await bindChatGptPlainReply(async () => 'picker-fixture', new AbortController().signal, 'gpt-6.2-sol')
    expect(transport).not.toHaveBeenCalled()
    if (bound.status !== 'ready') throw Error('missing primed model')
    const delta = vi.fn()
    const result = await bound.send('hello', new AbortController().signal, delta, {
      capabilities: [],
      definitions: [],
      execute: vi.fn(),
    })
    expect(result.status).toBe('invalid_tool')
    expect(delta).not.toHaveBeenCalled()
    expect(transport).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('only offers requested groups after validated discovery and never carries grants to another message', async () => {
  const call = (name: string, args: string) => ({ type: 'function_call', call_id: name, name, arguments: args })
  const discover = call('discover_tools', '{"categories":["authoring"]}')
  const draft = call('draft_test_suite', '{"name":"Guest"}')
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(terminal([discover]))
    .mockResolvedValueOnce(terminal([draft]))
    .mockResolvedValueOnce(terminal([draft]))
  const signal = new AbortController().signal
  const bound = await bindChatGptPlainReply(async () => 'fixture', signal, 'gpt-6.2-sol', transport)
  if (bound.status !== 'ready') throw Error('missing binding')
  const execute = vi
    .fn()
    .mockResolvedValue({ status: 'ok', requiresReview: true, result: { text: 'Draft', records: [] } })
  const tools = {
    definitions: [
      {
        type: 'function' as const,
        name: draft.name,
        description: 'Draft',
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
        strict: true,
      },
    ],
    capabilities: [{ name: draft.name, kind: 'editable draft' as const, output: 'local only' }],
    execute,
  }
  expect((await bound.send('prepare', signal, undefined, tools)).status).toBe('grounded')
  expect((await bound.send('try again', signal, undefined, tools)).status).toBe('invalid_tool')
  expect(execute).toHaveBeenCalledTimes(1)
  const names = transport.mock.calls
    .slice(1)
    .map(([, init]) => JSON.parse(String(init?.body)).tools[0].tools.map((tool: { name: string }) => tool.name))
  expect(names).toEqual([['discover_tools'], ['discover_tools', draft.name], ['discover_tools']])
  // Mixed calls in one response are refused, so ask the provider for a single call.
  const bodies = transport.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))
  expect(bodies.map(body => body.parallel_tool_calls)).toEqual([false, false, false])
})

it('accepts a single local capture through names-only discovery, never after a project read', async () => {
  const content = 'On /library, archived collections are now visible only to curators.'
  const fact = {
    subject: 'Collections',
    property: 'Visibility',
    value: 'visible only to curators',
    route: '/library',
    kind: 'ASSERTION',
    relation: 'EXCEPTION',
    anchor: 'archived collections',
  }
  const call = (name: string, args: object) => ({
    type: 'function_call',
    call_id: name,
    name,
    arguments: JSON.stringify(args),
  })
  const discover = call('discover_tools', { categories: ['workspace'] })
  const read = call('find_saved_workspace_records', {})
  const capture = call('capture_chat_facts', { reply: 'Check both roles.', facts: [fact] })
  const found = {
    status: 'ok',
    projection: { status: 'ok', data: { count: 2 } },
    result: { text: 'Found two.', records: [] },
  }
  const execute = vi.fn().mockResolvedValue(found)
  const run = async (...outputs: unknown[][]) => {
    const local = chatCaptureTools(
      {
        capabilities: [{ name: read.name, kind: 'read', output: 'minimal eligible' }],
        definitions: [{ type: 'function', name: read.name, description: 'Find records', strict: true, parameters: {} }],
        execute,
      },
      content,
      'private-source',
      'private-account',
    )
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(catalog())
    for (const output of outputs) transport.mockResolvedValueOnce(terminal(output))
    const signal = new AbortController().signal
    const bound = await bindChatGptPlainReply(async () => 'fixture', signal, 'gpt-6.2-sol', transport)
    if (bound.status !== 'ready') throw Error('missing binding')
    const delta = vi.fn()
    const result = await bound.send(content, signal, delta, local.registry)
    const requests = transport.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))
    expect(requests).toHaveLength(outputs.length)
    expect(JSON.stringify(requests)).not.toMatch(/private-source|private-account|Fixture answer/)
    for (const body of requests) expect(body.parallel_tool_calls).toBe(false)
    if (result.status === 'completed' && !result.records) expect(delta).toHaveBeenCalledWith(result.text)
    else expect(delta).not.toHaveBeenCalled()
    return { requests, result, proposal: local.proposal() }
  }
  for (const outputs of [[[reply, capture]], [[discover], [reply, capture]]]) {
    const { requests, result, proposal } = await run(...outputs)
    for (const body of requests) {
      expect(body.instructions).toContain(capture.name)
      expect(body.tools[0].tools).toContainEqual(expect.objectContaining({ name: capture.name }))
    }
    expect(result).toMatchObject({ status: 'completed', text: 'Check both roles.', records: [{ kind: 'KNOWLEDGE' }] })
    expect(proposal).toMatchObject({ sourceId: 'private-source', facts: [fact] })
  }
  // Local validation is independent of the ordinary project call decoder.
  const badQuote = { ...fact, value: 'Never leak this invented value' }
  const partial = call(capture.name, {
    reply: 'Both roles.',
    facts: [fact, badQuote, { ...fact, route: '/elsewhere' }, { ...fact, kind: 'REQUIREMENT' }],
  })
  const recovered = await run([partial])
  expect(recovered.proposal?.facts).toEqual([fact])
  expect(recovered.result).toMatchObject({ status: 'completed', text: expect.stringContaining('Both roles.') })
  expect(JSON.stringify(recovered.result)).not.toContain(badQuote.value)
  const larger = call(capture.name, { reply: 'Both roles.', facts: [fact] })
  expect((await run([{ ...larger, arguments: larger.arguments.padEnd(2400) }])).proposal?.facts).toEqual([fact])
  for (const [raw, reason] of [
    ['{', 'json'],
    ['x'.repeat(8200), 'size'],
    ['{}', 'count'],
    ['{"other":true}', 'envelope'],
  ]) {
    const attempt = await run([{ ...capture, arguments: raw }])
    expect(attempt.result).toMatchObject({ status: 'completed', text: expect.stringContaining(reason) })
    expect(attempt.proposal?.facts).toEqual([])
  }
  expect(await run([{ ...capture, namespace: 'other' }])).toMatchObject({
    result: { status: 'invalid_tool', captureIssue: 'capture-envelope' },
    proposal: undefined,
  })
  expect(await run([discover, capture])).toMatchObject({
    result: { status: 'invalid_tool', captureIssue: 'mixed-actions' },
    proposal: undefined,
  })
  expect(execute).not.toHaveBeenCalled()
  const discoveries = ['reports', 'changes', 'journeys'].map(group => [
    { ...call('discover_tools', { categories: ['workspace', group] }), call_id: group },
  ])
  const closing = await run([discover], ...discoveries, [reply])
  expect(closing.requests.at(-1).tool_choice).toBe('none')
  expect(JSON.stringify(closing.requests.at(-1))).not.toContain(capture.name)
  expect(closing.result).toEqual({ status: 'completed', text: 'Fixture answer.' })
  expect(closing.proposal).toBeUndefined()
  expect((await run([discover], ...discoveries, [capture])).proposal).toBeUndefined()
  const late = await run([discover], [read], [capture])
  expect(JSON.stringify(late.requests.at(-1))).not.toContain(capture.name)
  expect(late.result).toMatchObject({ status: 'grounded', text: expect.stringContaining('Found two.') })
  expect(late.proposal).toBeUndefined()
  expect(execute).toHaveBeenCalledOnce()
  const invalid = { ...call(read.name, { query: '' }), call_id: 'invalid' }
  execute.mockResolvedValueOnce({ status: 'invalid' })
  expect(await run([discover], [invalid])).toMatchObject({ result: { status: 'invalid_tool' }, proposal: undefined })
  for (const next of [reply, capture, { ...call(read.name, { query: 'revised' }), call_id: 'retry' }]) {
    execute.mockResolvedValueOnce(found).mockResolvedValueOnce({ status: 'invalid' })
    const retry = 'call_id' in next && next.call_id === 'retry'
    if (retry) execute.mockResolvedValueOnce({ ...found, result: { text: 'Revised match.', records: [] } })
    const followup = await run([discover], [read], [invalid], [next], ...(retry ? [[reply]] : []))
    const request = followup.requests[3]
    expect(request.input).toContainEqual({
      type: 'function_call_output',
      call_id: read.call_id,
      output: JSON.stringify(found.projection),
    })
    expect(request.input.at(-1)).toEqual({
      type: 'function_call_output',
      call_id: 'invalid',
      output: '{"status":"invalid"}',
    })
    expect(request.tool_choice).toBe('auto')
    expect(JSON.stringify(request)).not.toContain(capture.name)
    expect(followup.result).toMatchObject({ status: 'grounded', text: expect.stringContaining('Found two.') })
    if (retry) expect(followup.result).toMatchObject({ text: 'Found two.\n\nRevised match.' })
    expect(followup.proposal).toBeUndefined()
  }
})

it('delegates once to a listed model with no tools and synthesizes on the primary', async () => {
  const { chatTurnPolicy } = await import('./chat-turn-policy')
  const selection = {
    provider: 'CHATGPT' as const,
    model: 'gpt-6.2-sol',
    routing: { secondaryModel: 'gpt-6.1-sol', autoRoute: false, delegate: true, maxWorkers: 1 as const },
  }
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [{ id: selection.model }, { id: selection.routing.secondaryModel }] }))
    .mockResolvedValueOnce(
      terminal([{ type: 'function_call', call_id: '1', name: 'delegate_once', arguments: '{"tasks":["risks"]}' }]),
    )
    .mockResolvedValueOnce(terminal([reply]))
    .mockResolvedValueOnce(terminal([reply]))
  const signal = new AbortController().signal
  const bound = await bindChatGptPlainReply(async () => 'fixture', signal, selection.model, transport)
  if (bound.status !== 'ready') throw Error('no binding')
  const execute = vi.fn()
  const history = [
    { role: 'user' as const, content: 'Blogen search' },
    { role: 'assistant' as const, content: 'Check a known title' },
  ]
  await chatTurnPolicy.run({ project: 'private-id', conversation: 'chat', selection, history }, async () => {
    const result = await bound.send('Identify risks', signal, undefined, { definitions: [], capabilities: [], execute })
    expect(result.status).toBe('completed')
  })
  const bodies = transport.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))
  expect(bodies[0].input).toEqual([...history, { role: 'user', content: 'Identify risks' }])
  expect(JSON.stringify(bodies[1])).not.toContain('Blogen search')
  expect(JSON.stringify(bodies[2])).toContain('Blogen search')
  expect(bodies.map(body => body.model)).toEqual([selection.model, selection.routing.secondaryModel, selection.model])
  for (const body of bodies.slice(1)) {
    expect(body).not.toHaveProperty('tools')
    expect(JSON.stringify(body)).not.toContain('private-id')
  }
  expect(execute).not.toHaveBeenCalled()
})

it('shows tool-free primary synthesis as it arrives and keeps worker text private', async () => {
  const { chatTurnPolicy } = await import('./chat-turn-policy')
  const selection = {
    provider: 'CHATGPT' as const,
    model: 'gpt-6.2-sol',
    routing: { secondaryModel: 'gpt-6.1-sol', autoRoute: false, delegate: true, maxWorkers: 1 as const },
  }
  const finish = Promise.withResolvers<void>()
  const synthesis = new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        const encode = new TextEncoder()
        controller.enqueue(encode.encode('data: {"type":"response.output_text.delta","delta":"Primary "}\n\n'))
        await finish.promise
        controller.enqueue(encode.encode('data: {"type":"response.output_text.delta","delta":"answer"}\n\n'))
        controller.enqueue(
          encode.encode(
            `data: ${JSON.stringify({
              type: 'response.completed',
              response: {
                id: 'synthesis',
                status: 'completed',
                output: [{ ...reply, content: [{ type: 'output_text', text: 'Primary answer' }] }],
              },
            })}\n\n`,
          ),
        )
        controller.close()
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [{ id: selection.model }, { id: selection.routing.secondaryModel }] }))
    .mockResolvedValueOnce(
      terminal([{ type: 'function_call', call_id: '1', name: 'delegate_once', arguments: '{"tasks":["risks"]}' }]),
    )
    .mockResolvedValueOnce(terminal([{ ...reply, content: [{ type: 'output_text', text: 'Private worker note' }] }]))
    .mockResolvedValueOnce(synthesis)
  const signal = new AbortController().signal
  const bound = await bindChatGptPlainReply(async () => 'synthesis-fixture', signal, selection.model, transport)
  if (bound.status !== 'ready') throw Error('no binding')
  const visible: string[] = []
  try {
    const sent = chatTurnPolicy.run({ project: 'p', conversation: 'c', selection }, () =>
      bound.send('Identify risks', signal, text => visible.push(text), {
        definitions: [],
        capabilities: [],
        execute: vi.fn(),
      }),
    )
    await vi.waitFor(() => expect(visible).toEqual(['Primary ']))
    finish.resolve()
    expect(await sent).toEqual({ status: 'completed', text: 'Primary answer' })
    expect(visible).toEqual(['Primary ', 'answer'])
  } finally {
    finish.resolve()
  }
})
