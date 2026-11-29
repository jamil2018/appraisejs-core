import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it } from 'vitest'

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
  })
  expect(response).toBe('{"steps":[]}')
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
