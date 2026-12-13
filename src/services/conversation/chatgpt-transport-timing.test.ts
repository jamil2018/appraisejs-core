import { channel } from 'node:diagnostics_channel'
import { expect, it, vi } from 'vitest'

import { timeChat } from './chat-reply-progress'
import { withChatGptTransportTiming } from './chatgpt-transport-timing'

it('matches Undici headers and connection events to one ChatGPT request without recording request data', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const request = { origin: 'https://api.openai.com', path: '/v1/responses', headers: 'Bearer secret' }
  const unrelated = { origin: 'https://another.test', path: '/v1/responses' }
  const socket = {}
  try {
    await timeChat('CHATGPT', () =>
      withChatGptTransportTiming(async () => {
        channel('undici:request:create').publish({ request })
        channel('undici:request:create').publish({ request: unrelated })
        channel('undici:client:connected').publish({ socket })
        await Promise.resolve()
        channel('undici:client:sendHeaders').publish({ request: unrelated, socket })
        channel('undici:client:sendHeaders').publish({ request, socket })
        channel('undici:client:sendHeaders').publish({ request, socket })
      }),
    )
    const logs = info.mock.calls.map(([, entry]) => entry)
    expect(logs.filter(entry => entry?.stage === 'transportHeadersSent')).toHaveLength(1)
    expect(logs.filter(entry => entry?.stage === 'transportSocketConnected')).toHaveLength(1)
    expect(JSON.stringify(logs)).not.toMatch(/secret|another\.test|api\.openai\.com/)
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('leaves connection classification unknown when no matching socket event was observed', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const request = { origin: 'https://api.openai.com', path: '/v1/responses' }
  try {
    await timeChat('CHATGPT', () =>
      withChatGptTransportTiming(async () => {
        channel('undici:request:create').publish({ request })
        channel('undici:client:sendHeaders').publish({ request, socket: {} })
      }),
    )
    const stages = info.mock.calls.map(([, entry]) => entry?.stage)
    expect(stages).toContain('transportHeadersSent')
    expect(stages).not.toContain('transportSocketConnected')
    expect(stages).not.toContain('transportSocketReused')
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})

it('classifies an observed socket from an earlier request as reused', async () => {
  vi.stubEnv('APPRAISE_CHAT_TIMINGS', '1')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const socket = {}
  const request = { origin: 'https://api.openai.com', path: '/v1/responses' }
  try {
    await timeChat('CHATGPT', () =>
      withChatGptTransportTiming(async () => {
        channel('undici:client:connected').publish({ socket })
      }),
    )
    await new Promise(resolve => setTimeout(resolve, 2))
    info.mockClear()
    await timeChat('CHATGPT', () =>
      withChatGptTransportTiming(async () => {
        channel('undici:request:create').publish({ request })
        channel('undici:client:sendHeaders').publish({ request, socket })
      }),
    )
    const stages = info.mock.calls.map(([, entry]) => entry?.stage)
    expect(stages).toContain('transportSocketReused')
    expect(stages).not.toContain('transportSocketConnected')
  } finally {
    info.mockRestore()
    vi.unstubAllEnvs()
  }
})
