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
      if (fixture.mode === 'refused') {
        const error = {
          type: 'invalid_request_error',
          code: null,
          param: null,
          message: 'Unsupported parameter: stream_id',
        }
        const refusal = { type: 'error', status: 400, error }
        return this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(refusal) }))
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
  await expect(chat('a')).rejects.toThrow('limiting requests')
  expect(fixture.sent).toHaveLength(0)
})
it('never repeats a written prompt over HTTP after a disconnect', async () => {
  await chat('a')
  fixture.mode = 'interrupted'
  await expect(chat('b', 'a')).rejects.toThrow('did not confirm')
  expect(fixture.sent).toHaveLength(2)
  expect(transport.mock.calls.some(([url]) => String(url).endsWith('/responses'))).toBe(false)
})
it('names the rejected setting when OpenAI refuses a Chat or Journey request over the socket', async () => {
  fixture.mode = 'refused'
  await expect(chat('a')).rejects.toMatchObject({ refused: true, message: expect.stringContaining('stream_id') })
  vi.stubGlobal('fetch', transport)
  const sender = await bindChatGptJourneySender('fixture', model, { targetProjectId: 'p', journeyId: 'j', model })
  await expect(
    sender.run('assignment', undefined, signal, undefined, { key: 'analysis', turn: 'one' }),
  ).rejects.toMatchObject({ refused: true, message: expect.stringContaining('stream_id') })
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
