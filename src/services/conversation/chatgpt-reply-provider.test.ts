import { expect, it, vi } from 'vitest'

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

it.each([
  [400, 'rejected'],
  [401, 'connect'],
  [403, 'restricted'],
  [429, 'rate_limit'],
])('reports a definite admission rejection with status %s', async (status, expected) => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(catalog())
    .mockResolvedValueOnce(Response.json({ error: { message: 'provider diagnostic' } }, { status }))
  const send = createChatGptReplyProvider(async () => 'fixture', transport)
  await expect(send('Draft', new AbortController().signal)).resolves.toEqual({ status: expected })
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
