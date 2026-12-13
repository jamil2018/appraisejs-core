import { expect, it, vi } from 'vitest'
import { timeChat } from './chat-reply-progress'
import { readChatGptResponseTerminal } from './chatgpt-read-provider'
import { bindChatGptPlainReply } from './chatgpt-reply-provider'
import { createClaudeCodeChatStream } from '../provider-connection/claude-code-journey-stream'

it('records only bounded usage counts and first raw text for a tool-enabled ChatGPT turn', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const frames = [
      { type: 'response.output_text.delta', delta: 'unverified private prose' },
      { type: 'response.output_text.delta', delta: 'more private prose' },
      {
        type: 'response.completed',
        response: {
          id: 'test',
          status: 'completed',
          output: [],
          usage: { input_tokens: 11, output_tokens: 3, account: 'secret' },
        },
      },
    ]
    const response = new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
    await timeChat('CHATGPT', () => readChatGptResponseTerminal(response))
    const logs = info.mock.calls.map(([, event]) => event)
    expect(logs.filter(log => log?.stage === 'firstProviderText')).toHaveLength(1)
    expect(logs.filter(log => log?.stage === 'firstBodyChunk')).toHaveLength(1)
    expect(logs.filter(log => log?.stage === 'firstStreamFrame')).toHaveLength(1)
    expect(logs).toContainEqual(expect.objectContaining({ source: 'chatgpt', inputTokens: 11, outputTokens: 3 }))
    expect(JSON.stringify(logs)).not.toMatch(/secret|unverified private prose/)
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('separates ChatGPT request, response headers and the first streamed frame without logging a token', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const event = {
    type: 'response.completed',
    response: {
      id: 'sample',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'READY' }] }],
    },
  }
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'gpt-6.2-sol' }] }))
    .mockResolvedValueOnce(
      new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }),
    )
  try {
    await timeChat('CHATGPT', async () => {
      const bound = await bindChatGptPlainReply(
        async () => 'fixture-access-token',
        new AbortController().signal,
        'gpt-6.2-sol',
        transport,
      )
      if (bound.status !== 'ready') throw Error('missing model')
      await bound.send('A private prompt', new AbortController().signal)
    })
    const logs = info.mock.calls.map(([, event]) => event)
    const phases = logs.map(value => value?.stage)
    expect(phases.indexOf('requestStart')).toBeGreaterThanOrEqual(0)
    expect(phases.indexOf('responseHeaders')).toBeGreaterThan(phases.indexOf('requestStart'))
    expect(phases.indexOf('firstBodyChunk')).toBeGreaterThan(phases.indexOf('responseHeaders'))
    expect(phases.indexOf('firstStreamFrame')).toBeGreaterThan(phases.indexOf('firstBodyChunk'))
    expect(JSON.stringify(logs)).not.toMatch(/fixture-access-token|A private prompt|READY/)
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('ignores malformed token counts and records Claude first text once', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    await timeChat('CLAUDE_CODE', async () => {
      const stream = createClaudeCodeChatStream(() => {})
      stream.push(
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'one' } },
        }) + '\n',
      )
      stream.push(
        JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'two' } },
        }) + '\n',
      )
      stream.push(
        JSON.stringify({ type: 'result', usage: { input_tokens: Infinity, output_tokens: 1, account: 'secret' } }) +
          '\n',
      )
      stream.finish()
    })
    const logs = info.mock.calls.map(([, event]) => event)
    expect(logs.filter(log => log?.stage === 'firstProviderText')).toHaveLength(1)
    expect(logs.some(log => log?.source === 'claude')).toBe(false)
    expect(JSON.stringify(logs)).not.toMatch(/secret|one|two/)
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('records Claude terminal token totals without logging the terminal body', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    await timeChat('CLAUDE_CODE', async () => {
      const stream = createClaudeCodeChatStream(() => {})
      stream.push(
        JSON.stringify({ type: 'result', usage: { input_tokens: 24, output_tokens: 5 }, result: 'private output' }) +
          '\n',
      )
      stream.finish()
    })
    const logs = info.mock.calls.map(([, event]) => event)
    expect(logs).toContainEqual(expect.objectContaining({ source: 'claude', inputTokens: 24, outputTokens: 5 }))
    expect(JSON.stringify(logs)).not.toContain('private output')
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})
