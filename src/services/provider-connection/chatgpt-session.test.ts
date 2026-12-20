import { afterEach, expect, it, vi } from 'vitest'
import { retireChatGptSessions } from './chatgpt-session'
import { chatTurnPolicy } from '../conversation/chat-turn-policy'
import { bindChatGptPlainReply } from '../conversation/chatgpt-reply-provider'
import { bindChatGptJourneySender } from '../coordinator/chatgpt-journey-sender'

const fixture = vi.hoisted(() => ({
  token: 'test-token',
  mode: 'ok',
  sockets: [] as Array<{ close(): void }>,
  sent: [] as Record<string, unknown>[],
}))
vi.mock('./chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => true,
  chatGptConnection: { generation: 0, readLookupAccessToken: async () => fixture.token },
}))
vi.mock('undici', () => ({
  WebSocket: class extends EventTarget {
    readyState = 0
    constructor() {
      super()
      fixture.sockets.push(this)
      queueMicrotask(() => {
        if (fixture.mode === 'unsupported') return this.close()
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
      })
    }
    close() {
      if (this.readyState === 3) return
      this.readyState = 3
      this.dispatchEvent(new Event('close'))
    }
    send(data: string) {
      fixture.sent.push(JSON.parse(data))
      if (fixture.mode === 'interrupted') return this.close()
      if (
        fixture.mode === 'known-error' ||
        fixture.mode === 'unknown-error' ||
        fixture.mode === 'foreign-error' ||
        fixture.mode === 'malformed-stream' ||
        fixture.mode === 'server-error' ||
        fixture.mode === 'late-error'
      ) {
        if (fixture.mode === 'late-error')
          this.dispatchEvent(
            new MessageEvent('message', { data: JSON.stringify({ type: 'response.created', stream_id: 'main' }) }),
          )
        const error =
          fixture.mode !== 'unknown-error'
            ? { code: 'unsupported_parameter', param: 'tools', message: 'private-token' }
            : { code: 'new_unrecognized_error', message: 'private-token' }
        this.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify({
              type: 'error',
              ...(fixture.mode === 'foreign-error' ? { stream_id: 'other' } : {}),
              ...(fixture.mode === 'malformed-stream' ? { stream_id: '' } : {}),
              ...(fixture.mode === 'server-error' ? { status: 503 } : {}),
              error,
            }),
          }),
        )
        return
      }
      const event = {
        type: 'response.completed',
        response: {
          id: 'resp_' + fixture.sent.length,
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{}' }] }],
        },
      }
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }))
    }
  },
}))
const model = 'gpt-6.2-sol'
const signal = new AbortController().signal
const history = [{ role: 'user' as const, content: 'saved context' }]
const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url).endsWith('/models')) return Response.json({ data: [{ id: model }] })
  expect(JSON.parse(String(init?.body)).input).toEqual([...history, { role: 'user', content: 'continue' }])
  return new Response('', { status: 429 })
})
async function chat(turn: string, previousTurn?: string, key = 'chat') {
  const bound = await bindChatGptPlainReply(async () => fixture.token, signal, model, transport)
  if (bound.status !== 'ready') throw Error('missing model')
  return chatTurnPolicy.run(
    {
      project: 'p',
      conversation: key,
      selection: { provider: 'CHATGPT', model },
      session: { key, turn, previousTurn },
      history,
    },
    () => bound.send('continue', signal, undefined, { capabilities: [], definitions: [], execute: vi.fn() }),
  )
}
afterEach(() => {
  retireChatGptSessions()
  fixture.sent.length = fixture.sockets.length = 0
  fixture.token = 'test-token'
  fixture.mode = 'ok'
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})
it('continues only the exact completed Chat turn and restores full local history after connection loss', async () => {
  expect((await chat('a')).status).toBe('completed')
  await chat('b', 'a')
  expect(fixture.sockets).toHaveLength(1)
  expect(fixture.sent[1]).toMatchObject({
    previous_response_id: 'resp_1',
    store: false,
    input: [{ role: 'user', content: 'continue' }],
  })
  expect(fixture.sent[1]).not.toHaveProperty('stream')
  expect(fixture.sent[0]).not.toHaveProperty('stream_id')
  expect(fixture.sent[1]).not.toHaveProperty('stream_id')
  fixture.sockets[0].close()
  await chat('c', 'b')
  expect(fixture.sent[2].input).toEqual([...history, { role: 'user', content: 'continue' }])
  expect(fixture.sent[2]).not.toHaveProperty('previous_response_id')
})
it('isolates other conversations, failed turns, account rotations, sign-out and expiry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await chat('a')
  await chat('b', 'a', 'other')
  await chat('c', 'missing')
  fixture.token = 'changed'
  await chat('d', 'c')
  retireChatGptSessions()
  await chat('e', 'd')
  vi.setSystemTime(Date.now() + 31 * 60000)
  await chat('f', 'e')
  expect(fixture.sockets).toHaveLength(6)
  for (const body of fixture.sent) expect(body).not.toHaveProperty('previous_response_id')
})
it('uses HTTP with full history when the handshake is unavailable', async () => {
  fixture.mode = 'unsupported'
  expect((await chat('a')).status).toBe('rate_limit')
  expect(fixture.sent).toHaveLength(0)
})
it('never repeats a written prompt over HTTP after a disconnect', async () => {
  await chat('a')
  fixture.mode = 'interrupted'
  await expect(chat('b', 'a')).rejects.toThrow('did not confirm')
  expect(fixture.sent).toHaveLength(2)
  expect(transport.mock.calls.some(([url]) => String(url).endsWith('/responses'))).toBe(false)
})
it('maps only an explicit allowlisted provider rejection and keeps unknown errors uncertain', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  try {
    fixture.mode = 'known-error'
    expect((await chat('a')).status).toBe('rejected')
    fixture.mode = 'unknown-error'
    await expect(chat('b')).rejects.toThrow('did not confirm')
    expect(JSON.stringify(info.mock.calls)).toContain('unsupported_parameter')
    expect(JSON.stringify(info.mock.calls)).not.toContain('private-token')
  } finally {
    info.mockRestore()
  }
})
it.each(['late-error', 'foreign-error', 'malformed-stream', 'server-error'])(
  'keeps %s uncertain and never retries the written prompt',
  async mode => {
    fixture.mode = mode
    await expect(chat('a')).rejects.toThrow('did not confirm')
    expect(fixture.sent).toHaveLength(1)
    expect(transport.mock.calls.some(([url]) => String(url).endsWith('/responses'))).toBe(false)
  },
)
it('keeps the same recognized error uncertain for Journey requests', async () => {
  fixture.mode = 'known-error'
  vi.stubGlobal('fetch', transport)
  const bound = await bindChatGptJourneySender('fixture', model, { targetProjectId: 'p', journeyId: 'j', model })
  await expect(bound.run('assignment', undefined, signal, undefined, { key: 'journey', turn: 'a' })).rejects.toThrow(
    'did not confirm',
  )
  expect(fixture.sent).toHaveLength(1)
  expect(fixture.sent[0]).not.toHaveProperty('stream_id')
  expect(transport.mock.calls.some(([url]) => String(url).endsWith('/responses'))).toBe(false)
})
it('records a post-write close only when opted in and omits private turn data', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    fixture.mode = 'interrupted'
    vi.stubEnv('APPRAISE_CHAT_TIMINGS', '0')
    await expect(chat('secret-id')).rejects.toThrow('did not confirm')
    expect(info).not.toHaveBeenCalled()
    vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
    await expect(chat('other-secret-id')).rejects.toThrow('did not confirm')
    expect(info).toHaveBeenCalledWith('[chatgpt socket]', { kind: 'chat', stage: 'socket_closed' })
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/test-token|saved context|continue|secret-id/)
    expect(fixture.sent).toHaveLength(2)
  } finally {
    vi.unstubAllEnvs()
    info.mockRestore()
  }
})

it('continues a Journey role with its complete current assignment and isolates other roles and Chat', async () => {
  vi.stubGlobal('fetch', transport)
  async function run(key: string, turn: string, previousTurn?: string) {
    const bound = await bindChatGptJourneySender('fixture', model, { targetProjectId: 'p', journeyId: 'j', model })
    return bound.run('assignment ' + turn, undefined, signal, undefined, { key, turn, previousTurn })
  }
  await chat('first', undefined, 'analysis')
  await run('analysis', 'one', 'first')
  await run('analysis', 'two', 'one')
  await run('designer', 'three', 'two')
  expect(fixture.sent[1]).not.toHaveProperty('previous_response_id')
  expect(fixture.sent[2]).toMatchObject({
    previous_response_id: 'resp_2',
    input: [{ role: 'user', content: 'assignment two' }],
  })
  expect(fixture.sent[1]).not.toHaveProperty('stream_id')
  expect(fixture.sent[2]).not.toHaveProperty('stream_id')
  expect(fixture.sent[3]).not.toHaveProperty('previous_response_id')
})

it('rechecks the live account after opening a socket and before writing', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce('fixture-account')
    .mockResolvedValueOnce('fixture-account')
    .mockResolvedValue('new-account')
  const bound = await bindChatGptPlainReply(read, signal, model, transport)
  if (bound.status !== 'ready') throw Error('missing model')
  await expect(
    chatTurnPolicy.run(
      {
        project: 'p',
        conversation: 'c',
        selection: { provider: 'CHATGPT', model },
        session: { key: 'c', turn: 'a' },
        history,
      },
      () => bound.send('continue', signal, undefined, { capabilities: [], definitions: [], execute: vi.fn() }),
    ),
  ).rejects.toThrow('account changed')
  expect(fixture.sent).toHaveLength(0)
  expect(transport.mock.calls.some(([url]) => String(url).endsWith('/responses'))).toBe(false)
})
