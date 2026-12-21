import { vi } from 'vitest'
import { createCursorConnection } from '@/services/provider-connection/cursor-connection-service'
import type { CursorSdk } from '@/services/provider-connection/cursor-sdk'

export function grokFixture() {
  const login = vi.fn(async () => ({ apiKey: 'synthetic-browser', apiKeyExpiresAtMs: Date.now() + 60_000 }))
  const me = vi.fn(async () => ({ userId: 123 }))
  const list = vi.fn(async () => [{ id: 'fixture', displayName: 'Fixture' }])
  const dispose = vi.fn(async () => {})
  const cancel = vi.fn(async () => {})
  const output = { chunks: ['Chat ', 'fixture'], status: 'finished', tool: false, runId: 'run' }
  const send = vi.fn(async (prompt: string, options: { signal: AbortSignal }) => {
    options.signal.throwIfAborted()
    if (!prompt) throw new Error('Missing prompt')
    return {
      agentId: 'agent',
      id: 'run',
      status: output.status,
      async *stream() {
        const ids = { agent_id: 'agent', run_id: output.runId }
        if (output.tool) yield { ...ids, type: 'tool_call' }
        for (const text of output.chunks)
          yield { ...ids, type: 'assistant', message: { content: [{ type: 'text', text }] } }
      },
      wait: async () => ({ id: 'run', status: output.status }),
      cancel,
    }
  })
  const agent = { agentId: 'agent', send, [Symbol.asyncDispose]: dispose }
  const create = vi.fn<(options: unknown) => Promise<typeof agent>>(async () => agent)
  const resume = vi.fn(async () => agent)
  const sdk = {
    Cursor: { auth: { login }, me, models: { list } },
    Agent: { create, resume },
    emptyFs: () => ({ empty: true }),
    JsonlLocalAgentStore: class {},
  } as unknown as CursorSdk
  const connection = createCursorConnection(async () => sdk)
  return { connection, login, me, list, create, resume, send, output, dispose, cancel }
}
