import { timeChat } from '@/services/conversation/chat-reply-progress'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'

import { requestCursorJourney, requestCursorModelOptions } from './cursor-acp'

type Packet = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown }

function sessionChild(reply: (packet: Packet, send: (value: object) => void) => void): {
  child: ChildProcessWithoutNullStreams
  sent: Packet[]
} {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  const sent: Packet[] = []
  let input = ''
  child.stdin.on('data', (chunk: Buffer) => {
    input += chunk.toString('utf8')
    for (;;) {
      const end = input.indexOf('\n')
      if (end === -1) break
      const packet = JSON.parse(input.slice(0, end)) as Packet
      input = input.slice(end + 1)
      sent.push(packet)
      reply(packet, value =>
        queueMicrotask(() => child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`)),
      )
    }
  })
  return { child: child as unknown as ChildProcessWithoutNullStreams, sent }
}

const models = {
  availableModels: [
    { modelId: 'auto', name: 'Auto' },
    { modelId: 'composer-2', displayName: 'Composer 2' },
  ],
  currentModelId: 'auto',
}

function standardReply(packet: Packet, send: (value: object) => void) {
  if (packet.method === 'initialize') send({ id: packet.id, result: { protocolVersion: 1 } })
  if (packet.method === 'session/new') {
    send({
      id: packet.id,
      result: {
        sessionId: 'session-1',
        modes: { currentModeId: 'agent', availableModes: [{ id: 'agent' }, { id: 'ask' }] },
        models,
      },
    })
  }
  if (packet.method === 'session/set_mode' || packet.method === 'session/set_model') {
    send({ id: packet.id, result: {} })
  }
}

it('reads the authenticated session model catalog without prompting', async () => {
  const { child, sent } = sessionChild(standardReply)
  const options = await requestCursorModelOptions(child, '/private/tmp/appraise-cursor', new AbortController().signal)
  expect(options).toEqual([
    { value: 'auto', label: 'Auto' },
    { value: 'composer-2', label: 'Composer 2' },
  ])
  expect(sent.map(packet => packet.method)).toEqual(['initialize', 'session/new'])
  expect(sent[1].params).toEqual({ cwd: '/private/tmp/appraise-cursor', mcpServers: [] })
})

it('selects an available model in Ask mode and returns one clean JSON proposal', async () => {
  const reportProgress = vi.fn()
  const { child, sent } = sessionChild((packet, send) => {
    standardReply(packet, send)
    if (packet.method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: 'session-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"steps":' } },
        },
      })
      send({
        method: 'session/update',
        params: {
          sessionId: 'session-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[]}' } },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    }
  })
  const response = await requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
    prompt: 'Create approved tests',
    outputSchema: { type: 'object', properties: { steps: { type: 'array' } } },
    model: 'composer-2',
    reportProgress,
  })
  expect(response).toBe('{"steps":[]}')
  expect(reportProgress.mock.calls).toEqual([['REQUEST_SENT'], ['RESPONSE_STARTED']])
  expect(sent.map(packet => packet.method)).toEqual([
    'initialize',
    'session/new',
    'session/set_mode',
    'session/set_model',
    'session/prompt',
  ])
  expect(sent[3].params).toEqual({ sessionId: 'session-1', modelId: 'composer-2' })
  expect(JSON.stringify(sent[4].params)).toContain('Create approved tests')
})

it('publishes only tagged assistant text before the prompt completes', async () => {
  const observed = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const reportProgress = vi.fn(update => {
    if (typeof update !== 'string') observed.resolve()
  })
  const { child } = sessionChild((packet, send) => {
    standardReply(packet, send)
    if (packet.method !== 'session/prompt') return
    const update = (sessionUpdate: string, text: string) =>
      send({
        method: 'session/update',
        params: { sessionId: 'session-1', update: { sessionUpdate, content: { type: 'text', text } } },
      })
    update('agent_thought_chunk', '[Journey update]Private thinking[/Journey update]')
    update('agent_message_chunk', '\n[Journey ')
    update('agent_message_chunk', 'update] I’m checking the reservation flow. [/Journey ')
    update('agent_message_chunk', 'update]')
    void finish.promise.then(() => {
      update('agent_message_chunk', '\n{"criteria":["[Journey update]Inside JSON[/Journey update]"]}')
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    })
  })
  const reply = requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
    prompt: 'Review the reservation brief',
    reportProgress,
  })
  try {
    await Promise.race([
      observed.promise,
      reply.then(() => {
        throw new Error('Prompt finished before commentary')
      }),
    ])
    expect(reportProgress.mock.calls).toEqual([
      ['REQUEST_SENT'],
      ['RESPONSE_STARTED'],
      [{ kind: 'COMMENTARY', text: 'I’m checking the reservation flow.' }],
    ])
  } finally {
    finish.resolve()
  }
  await expect(reply).resolves.toBe('{"criteria":["[Journey update]Inside JSON[/Journey update]"]}')
  expect(reportProgress).toHaveBeenCalledTimes(3)
})

it('refuses a model absent from the account catalog before prompting', async () => {
  const { child, sent } = sessionChild(standardReply)
  await expect(
    requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
      prompt: 'Create approved tests',
      model: 'unavailable-model',
    }),
  ).rejects.toThrow('model is unavailable')
  expect(sent.some(packet => packet.method === 'session/prompt')).toBe(false)
})

it('cancels permission requests and rejects a tool-bearing answer', async () => {
  const { child, sent } = sessionChild((packet, send) => {
    standardReply(packet, send)
    if (packet.method === 'session/prompt') {
      send({ id: 99, method: 'session/request_permission', params: { sessionId: 'session-1' } })
      send({
        method: 'session/update',
        params: { sessionId: 'session-1', update: { sessionUpdate: 'tool_call' } },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    }
  })
  await expect(
    requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
      prompt: 'Create approved tests',
    }),
  ).rejects.toThrow('requested a tool')
  expect(sent.find(packet => packet.id === 99)?.result).toEqual({ outcome: { outcome: 'cancelled' } })
})

it.each(['not json', '[]', '{"ok":true}{"extra":true}'])(
  'rejects an invalid or multi-object proposal',
  async proposal => {
    const { child } = sessionChild((packet, send) => {
      standardReply(packet, send)
      if (packet.method === 'session/prompt') {
        send({
          method: 'session/update',
          params: {
            sessionId: 'session-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: proposal } },
          },
        })
        send({ id: packet.id, result: { stopReason: 'end_turn' } })
      }
    })
    await expect(
      requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
        prompt: 'Create approved tests',
      }),
    ).rejects.toThrow(/invalid JSON|JSON object/)
  },
)

it('streams plain chat text before completion while ignoring non-message updates', async () => {
  const arrived = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const chunks: string[] = []
  const { child, sent } = sessionChild((packet, send) => {
    standardReply(packet, send)
    if (packet.method !== 'session/prompt') return
    send({
      method: 'session/update',
      params: {
        sessionId: 'session-1',
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private' } },
      },
    })
    send({
      method: 'session/update',
      params: {
        sessionId: 'session-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } },
      },
    })
    void finish.promise.then(() => {
      send({
        method: 'session/update',
        params: {
          sessionId: 'session-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'there.' } },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    })
  })
  const reply = requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
    prompt: 'Say hello',
    onChatText: text => {
      chunks.push(text)
      arrived.resolve()
    },
  })
  try {
    await arrived.promise
    expect(chunks).toEqual(['Hello '])
    const prompt = sent.find(packet => packet.method === 'session/prompt')
    expect(JSON.stringify(prompt?.params)).toContain('plain text')
  } finally {
    finish.resolve()
  }
  await expect(reply).resolves.toBe('Hello there.')
  expect(chunks).toEqual(['Hello ', 'there.'])
})

it('rejects an empty plain chat response', async () => {
  const { child } = sessionChild((packet, send) => {
    standardReply(packet, send)
    if (packet.method === 'session/prompt') send({ id: packet.id, result: { stopReason: 'end_turn' } })
  })
  await expect(
    requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
      prompt: 'Say hello',
      onChatText: vi.fn(),
    }),
  ).rejects.toThrow('response was empty')
})

it('stops emitting chat text after the provider requests a tool', async () => {
  const onChatText = vi.fn()
  const { child } = sessionChild((packet, send) => {
    standardReply(packet, send)
    if (packet.method !== 'session/prompt') return
    send({
      method: 'session/update',
      params: { sessionId: 'session-1', update: { sessionUpdate: 'tool_call' } },
    })
    send({
      method: 'session/update',
      params: {
        sessionId: 'session-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Untrusted' } },
      },
    })
    send({ id: packet.id, result: { stopReason: 'end_turn' } })
  })
  await expect(
    requestCursorJourney(child, '/private/tmp/appraise-cursor', new AbortController().signal, {
      prompt: 'Say hello',
      onChatText,
    }),
  ).rejects.toThrow('requested a tool')
  expect(onChatText).not.toHaveBeenCalled()
})

it('correlates concurrent split-frame chats without exposing payloads or failed child details', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const runs = await Promise.allSettled(
      ['ok', 'cancel', 'failure'].map(mode =>
        timeChat('CURSOR', async () => {
          const stop = new AbortController()
          const { child } = sessionChild((packet, send) => {
            standardReply(packet, send)
            if (packet.method !== 'session/prompt') return
            if (mode === 'cancel') stop.abort()
            if (mode !== 'ok') return send({ id: packet.id, error: { message: 'private-token' } })
            child.stdout.emit('data', Buffer.from('{"jsonrpc":"2.0","method":"session/'))
            child.stdout.emit(
              'data',
              Buffer.from(
                'update","params":{"sessionId":"session-1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"private-answer"}}}}\n',
              ),
            )
            send({ id: packet.id, result: { stopReason: 'end_turn' } })
          })
          return requestCursorJourney(child, '/private/path', stop.signal, {
            prompt: 'private-query',
            model: 'composer-2',
            onChatText: vi.fn(),
          })
        }),
      ),
    )
    expect(runs.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
    const events = log.mock.calls.map(([, data]) => data)
    expect(JSON.stringify(events)).not.toMatch(/private|session-1|composer-2/)
    const traces = new Set(events.map(e => e.trace))
    expect(traces.size).toBe(3)
    for (const [index, trace] of [...traces].entries()) {
      expect(trace).toMatch(/^[a-f0-9-]{36}$/)
      const stages = events.filter(e => e.trace === trace).map(e => e.stage)
      expect(stages.slice(0, 6)).toEqual(['begin', 'initialize', 'session', 'mode', 'model', 'promptWritten'])
      expect(stages.slice(6)).toEqual(
        index === 0 ? ['firstUpdate'] : index === 1 ? ['aborted'] : ['acpSessionError', 'aborted'],
      )
    }
  } finally {
    log.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('initializes once and opens isolated sessions with distinct request IDs for every warm message', async () => {
  let session = 0
  const { child, sent } = sessionChild((packet, send) => {
    if (packet.method === 'session/new')
      return send({
        id: packet.id,
        result: { sessionId: 'chat-' + ++session, modes: { currentModeId: 'ask', availableModes: [] }, models },
      })
    if (packet.method !== 'session/prompt') return standardReply(packet, send)
    send({
      method: 'session/update',
      params: {
        sessionId: packet.params?.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer-' + session } },
      },
    })
    send({ id: packet.id, result: { stopReason: 'end_turn' } })
  })
  for (const i of [1, 2, 3]) {
    const delta = vi.fn()
    expect(
      await requestCursorJourney(child, '/tmp', new AbortController().signal, {
        prompt: 'prompt-' + i,
        onChatText: delta,
      }),
    ).toBe('answer-' + i)
    expect(delta).toHaveBeenCalledExactlyOnceWith('answer-' + i)
  }
  expect(sent.filter(p => p.method === 'initialize')).toHaveLength(1)
  expect(sent.filter(p => p.method === 'session/prompt').map(p => p.params?.sessionId)).toEqual([
    'chat-1',
    'chat-2',
    'chat-3',
  ])
  expect(new Set(sent.map(p => p.id)).size).toBe(sent.length)
  expect(child.stdout.listenerCount('data')).toBe(2)
  child.stdout.destroy()
})

it('refuses a recycled ACP session identifier before writing a second prompt', async () => {
  const { child, sent } = sessionChild(standardReply)
  const signal = new AbortController().signal
  await requestCursorModelOptions(child, '/tmp', signal)
  await expect(requestCursorJourney(child, '/tmp', signal, { prompt: 'private', onChatText: vi.fn() })).rejects.toThrow(
    'reused',
  )
  expect(sent.some(p => p.method === 'session/prompt')).toBe(false)
  child.stdout.destroy()
})

it.each([
  { name: 'invalid params', stage: 'acpInvalidParams', reply: { error: { code: -32602, message: 'private-token' } } },
  { name: 'session failure', stage: 'acpSessionError', reply: { error: { code: -32000, message: 'private-token' } } },
  { name: 'unexpected stop', stage: 'acpUnexpectedStop', reply: { result: { stopReason: 'cancelled' } } },
  { name: 'empty response', stage: 'acpEmptyResponse', reply: { result: { stopReason: 'end_turn' } } },
])('records sanitized ACP category for $name', async ({ stage, reply }) => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const { child } = sessionChild((packet, send) => {
      standardReply(packet, send)
      if (packet.method === 'session/prompt') send({ id: packet.id, ...reply })
    })
    await expect(
      timeChat('CURSOR', () =>
        requestCursorJourney(child, '/private/path', new AbortController().signal, {
          prompt: 'private-query',
          onChatText: vi.fn(),
        }),
      ),
    ).rejects.toThrow()
    const events = log.mock.calls.map(([, event]) => event)
    expect(events.map(event => event.stage)).toContain(stage)
    expect(JSON.stringify(events)).not.toMatch(/private|session-1|cancelled|-32602|-32000/)
    child.stdout.destroy()
  } finally {
    log.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('classifies a malformed ACP frame without recording its content', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const { child } = sessionChild((packet, send) => {
      standardReply(packet, send)
      if (packet.method === 'session/prompt') {
        queueMicrotask(() => child.stdout.emit('data', Buffer.from('{private-token}\n')))
      }
    })
    await expect(
      timeChat('CURSOR', () =>
        requestCursorJourney(child, '/private/path', new AbortController().signal, {
          prompt: 'private-query',
          onChatText: vi.fn(),
        }),
      ),
    ).rejects.toThrow()
    const events = log.mock.calls.map(([, event]) => event)
    expect(events.map(event => event.stage)).toContain('acpProtocolError')
    expect(JSON.stringify(events)).not.toContain('private')
    child.stdout.destroy()
  } finally {
    log.mockRestore()
    vi.unstubAllEnvs()
  }
})

it.each([
  { name: 'closed stream', stage: 'acpClosed' },
  { name: 'tool request', stage: 'acpToolRejected' },
  { name: 'session mismatch', stage: 'acpSessionMismatch' },
])('records sanitized ACP category for $name', async ({ name, stage }) => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const { child } = sessionChild((packet, send) => {
      standardReply(packet, send)
      if (packet.method !== 'session/prompt') return
      if (name === 'closed stream') {
        queueMicrotask(() => (child.stdout as PassThrough).end())
        return
      }
      send({
        method: 'session/update',
        params: {
          sessionId: name === 'session mismatch' ? 'private-other-session' : 'session-1',
          update: { sessionUpdate: name === 'tool request' ? 'tool_call' : 'agent_message_chunk' },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    })
    await expect(
      timeChat('CURSOR', () =>
        requestCursorJourney(child, '/private/path', new AbortController().signal, {
          prompt: 'private-query',
          onChatText: vi.fn(),
        }),
      ),
    ).rejects.toThrow()
    const events = log.mock.calls.map(([, event]) => event)
    expect(events.map(event => event.stage)).toContain(stage)
    expect(JSON.stringify(events)).not.toContain('private')
    child.stdout.destroy()
  } finally {
    log.mockRestore()
    vi.unstubAllEnvs()
  }
})

it.each([
  ['catalogue', 'available_commands_update', true],
  ['catalogue', 'session_info_update', true],
  ['catalogue', 'unknown_event', false],
  ['catalogue', 'tool_call', false],
  ['catalogue', 'agent_message_chunk', false],
  ['foreign', 'available_commands_update', false],
] as const)('handles late %s %s without crossing session boundaries', async (sessionId, sessionUpdate, allowed) => {
  let discovery = true
  const { child, sent } = sessionChild((packet, send) => {
    if (packet.method === 'session/new') {
      send({
        id: packet.id,
        result: {
          sessionId: discovery ? 'catalogue' : 'active',
          modes: { currentModeId: 'ask', availableModes: [] },
          models,
        },
      })
      discovery = false
      return
    }
    if (packet.method !== 'session/prompt') return standardReply(packet, send)
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate } } })
    send({
      method: 'session/update',
      params: {
        sessionId: 'active',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'active reply' } },
      },
    })
    send({ id: packet.id, result: { stopReason: 'end_turn' } })
  })
  const signal = new AbortController().signal
  await requestCursorModelOptions(child, '/tmp', signal)
  const delta = vi.fn()
  const answer = requestCursorJourney(child, '/tmp', signal, { prompt: 'hello', onChatText: delta })
  if (allowed) {
    await expect(answer).resolves.toBe('active reply')
    expect(delta).toHaveBeenCalledExactlyOnceWith('active reply')
  } else {
    await expect(answer).rejects.toThrow()
    expect(delta).not.toHaveBeenCalled()
  }
  expect(sent.filter(p => p.method === 'session/prompt')).toHaveLength(1)
  child.stdout.destroy()
})

it('continues a confirmed session and reconstructs after a missing turn', async () => {
  let nextSession = 0
  const { child, sent } = sessionChild((packet, send) => {
    if (packet.method === 'initialize') send({ id: packet.id, result: { protocolVersion: 1 } })
    if (packet.method === 'session/new')
      send({
        id: packet.id,
        result: {
          sessionId: `session-${++nextSession}`,
          modes: { currentModeId: 'ask', availableModes: [{ id: 'ask' }] },
          models,
        },
      })
    if (packet.method === 'session/set_mode') send({ id: packet.id, result: {} })
    if (packet.method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: packet.params?.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    }
  })
  const signal = new AbortController().signal
  const call = (previousTurn: string | undefined, turn: string) =>
    requestCursorJourney(child, '/tmp', signal, {
      prompt: 'Full context',
      continuationPrompt: 'Current turn only',
      sessionKey: 'conversation-1',
      previousTurn,
      turn,
      onChatText: () => {},
    })
  await call(undefined, 'turn-1')
  await call('turn-1', 'turn-2')
  await call('missing-turn', 'turn-3')
  expect(
    sent
      .filter(packet => packet.method === 'session/prompt')
      .map(packet => [packet.params?.sessionId, (packet.params?.prompt as Array<{ text: string }>)[0]?.text]),
  ).toEqual([
    ['session-1', expect.stringContaining('Full context')],
    ['session-1', expect.stringContaining('Current turn only')],
    ['session-2', expect.stringContaining('Full context')],
  ])
})

it('rebuilds after expiry during the mode check, before writing the prompt', async () => {
  let nextSession = 0
  const { child, sent } = sessionChild((packet, send) => {
    if (packet.method === 'initialize') send({ id: packet.id, result: { protocolVersion: 1 } })
    if (packet.method === 'session/new')
      send({
        id: packet.id,
        result: {
          sessionId: `session-${++nextSession}`,
          modes: { currentModeId: 'ask', availableModes: [] },
          models,
        },
      })
    if (packet.method === 'session/set_mode') send({ id: packet.id, error: { code: 'SESSION_EXPIRED' } })
    if (packet.method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: packet.params?.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    }
  })
  const signal = new AbortController().signal
  const call = (previousTurn: string | undefined, turn: string) =>
    requestCursorJourney(child, '/tmp', signal, {
      prompt: 'Full context',
      continuationPrompt: 'Current turn only',
      sessionKey: 'conversation-2',
      previousTurn,
      turn,
      onChatText: () => {},
    })
  await call(undefined, 'turn-1')
  await call('turn-1', 'turn-2')
  expect(sent.filter(packet => packet.method === 'session/prompt').map(packet => packet.params?.sessionId)).toEqual([
    'session-1',
    'session-2',
  ])
  expect(
    (sent.filter(packet => packet.method === 'session/prompt')[1]?.params?.prompt as Array<{ text: string }>)[0]?.text,
  ).toContain('Full context')
})

it.each([false, true])('never replays a written prompt after expiry (partial output=%s)', async partial => {
  let session = 0
  const { child, sent } = sessionChild((packet, send) => {
    if (packet.method === 'initialize') send({ id: packet.id, result: { protocolVersion: 1 } })
    if (packet.method === 'session/new')
      send({
        id: packet.id,
        result: {
          sessionId: `session-${++session}`,
          modes: { currentModeId: 'ask', availableModes: [] },
          models,
        },
      })
    if (packet.method === 'session/set_mode') send({ id: packet.id, result: {} })
    if (packet.method === 'session/prompt') {
      if (packet.params?.sessionId === 'session-1' && sent.filter(p => p.method === 'session/prompt').length > 2) {
        if (partial)
          send({
            method: 'session/update',
            params: {
              sessionId: 'session-1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'partial' },
              },
            },
          })
        send({ id: packet.id, error: { code: 'SESSION_EXPIRED' } })
        return
      }
      send({
        method: 'session/update',
        params: {
          sessionId: packet.params?.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'reply' },
          },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    }
  })
  const send = (sessionKey: string, turn: string, previousTurn?: string) =>
    requestCursorJourney(child, '/tmp', new AbortController().signal, {
      prompt: 'Full',
      continuationPrompt: 'Next',
      sessionKey,
      previousTurn,
      turn,
      onChatText: () => {},
    })
  await send('one', 'one-first')
  await send('two', 'two-first')
  await expect(send('one', 'one-second', 'one-first')).rejects.toThrow('session expired')
  expect(sent.filter(p => p.method === 'session/new')).toHaveLength(2)
  expect(sent.filter(p => p.method === 'session/prompt')).toHaveLength(3)
})

it('does not retain a Chat protocol marker as conversational history', async () => {
  let session = 0
  const { child, sent } = sessionChild((packet, send) => {
    if (packet.method === 'initialize') send({ id: packet.id, result: { protocolVersion: 1 } })
    if (packet.method === 'session/new')
      send({
        id: packet.id,
        result: {
          sessionId: `session-${++session}`,
          modes: { currentModeId: 'ask', availableModes: [] },
          models,
        },
      })
    if (packet.method === 'session/set_mode') send({ id: packet.id, result: {} })
    if (packet.method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: packet.params?.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'APPRAISE_DELEGATE: risks' },
          },
        },
      })
      send({ id: packet.id, result: { stopReason: 'end_turn' } })
    }
  })
  const signal = new AbortController().signal
  for (const [previousTurn, turn] of [
    [undefined, 'first'],
    ['first', 'second'],
  ]) {
    await requestCursorJourney(child, '/tmp', signal, {
      prompt: 'Full context',
      sessionKey: 'chat',
      previousTurn,
      turn,
      onChatText: () => {},
    })
  }
  expect(sent.filter(packet => packet.method === 'session/new')).toHaveLength(2)
})
