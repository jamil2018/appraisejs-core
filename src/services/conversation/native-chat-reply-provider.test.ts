import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { bindManagedJourneySender } from '@/services/coordinator/app-managed-provider-sender'
import type { ClaudeCodeCli } from '@/services/provider-connection/claude-code-cli'
import { createClaudeCodeConnection } from '@/services/provider-connection/claude-code-connection-service'
import type { CursorCli } from '@/services/provider-connection/cursor-cli'
import { createCursorConnection } from '@/services/provider-connection/cursor-connection-service'

import { chatTurnPolicy } from './chat-turn-policy'
import { bindNativeChatReply, readNativeChatReplyModels } from './native-chat-reply-provider'

const fixtures = vi.hoisted(() => ({
  claude: {} as ReturnType<typeof createClaudeCodeConnection>,
  cursor: {} as ReturnType<typeof createCursorConnection>,
  cursorTurn: vi.fn(),
  cursorModels: vi.fn(),
}))

vi.mock('@/services/provider-connection/claude-code-connection-service', async original => ({
  ...(await original<typeof import('@/services/provider-connection/claude-code-connection-service')>()),
  bindClaudeCodeJourney: () => fixtures.claude.bindJourney(),
  getClaudeCodeModelOptions: () => fixtures.claude.modelOptions(),
}))
vi.mock('@/services/provider-connection/cursor-connection-service', async original => ({
  ...(await original<typeof import('@/services/provider-connection/cursor-connection-service')>()),
  bindCursorJourney: () => fixtures.cursor.bindJourney(),
  getCursorModelOptions: () => fixtures.cursor.modelOptions(),
}))
vi.mock('@/services/provider-connection/cursor-chat-transport', () => ({
  createCursorChatTransport: () => ({ discover: fixtures.cursorModels, reusable: () => false, clear: async () => {} }),
}))
vi.mock('@/services/provider-connection/cursor-acp', async original => ({
  ...(await original<typeof import('@/services/provider-connection/cursor-acp')>()),
  requestCursorJourney: fixtures.cursorTurn,
  requestCursorModelOptions: fixtures.cursorModels,
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'true')
})

afterEach(() => vi.unstubAllEnvs())

function chatResult(emit: (text: string) => void) {
  emit('Chat ')
  emit('fixture')
  return { result: 'Chat fixture' }
}

it('feeds Chat and Journey through the same Claude Code sign-in and checks the selected model when reopened', async () => {
  let loggedIn = false
  const model = 'sonnet'
  const native = vi.fn<ClaudeCodeCli['run']>(async (command, options) => {
    if (command === 'login') loggedIn = true
    if (command === 'logout') loggedIn = false
    if (command === 'status') {
      return {
        exitCode: loggedIn ? 0 : 1,
        output: JSON.stringify({
          loggedIn,
          authMethod: 'claude.ai',
          apiProvider: 'firstParty',
          subscriptionType: 'pro',
          email: 'fixture@example.test',
        }),
      }
    }
    if (command === 'models') {
      return {
        exitCode: 0,
        output: JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: 'appraise-models',
            response: { models: [{ value: model, displayName: 'Sonnet' }] },
          },
        }),
      }
    }
    if (command === 'journey') {
      const emit = options?.onChatText
      const payload = emit ? chatResult(emit) : { structured_output: { role: 'analysis' } }
      return {
        exitCode: 0,
        output: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...payload }),
      }
    }
    return { exitCode: 0, output: '' }
  })
  const resolve = async () => ({ executableSha256: 'a'.repeat(64), run: native })
  fixtures.claude = createClaudeCodeConnection(resolve)
  await expect(bindNativeChatReply('CLAUDE_CODE', model)).rejects.toThrow(/check claude code/i)
  await fixtures.claude.signIn()
  await vi.waitFor(async () => expect(await fixtures.claude.status()).toMatchObject({ state: 'connected' }))
  fixtures.claude = createClaudeCodeConnection(resolve)
  const chat = await bindNativeChatReply('CLAUDE_CODE', model)
  const journey = await bindManagedJourneySender('CLAUDE_CODE', { managedWorkerModel: model })
  const chunks: string[] = []
  await expect(
    chatTurnPolicy.run(
      { project: 'p', conversation: 'c', selection: { provider: 'CLAUDE_CODE', model, effort: 'high' } },
      () => chat('Fresh typed text', new AbortController().signal, text => chunks.push(text)),
    ),
  ).resolves.toEqual({
    status: 'completed',
    text: 'Chat fixture',
  })
  expect(chunks).toEqual(['Chat ', 'fixture'])
  expect(native.mock.calls.find(([command]) => command === 'journey')?.[1]?.journeyEffort).toBe('high')
  await expect(journey.run('Journey evidence', { type: 'object' })).resolves.toEqual('{"role":"analysis"}')
  expect(native.mock.calls.filter(([command]) => command === 'login')).toHaveLength(1)
  expect(
    native.mock.calls.filter(([command]) => command === 'journey').map(([, options]) => options?.journeyModel),
  ).toEqual([model, model])
  await expect(bindNativeChatReply('CLAUDE_CODE', 'opus')).rejects.toThrow(/selected.*model is unavailable/i)
  await fixtures.claude.signOut()
  await expect(bindNativeChatReply('CLAUDE_CODE', model)).rejects.toThrow(/check claude code/i)
  await fixtures.claude.signIn()
  await vi.waitFor(async () => expect(await fixtures.claude.status()).toMatchObject({ state: 'connected' }))
  expect(await readNativeChatReplyModels('CLAUDE_CODE')).toMatchObject({ state: 'available' })
  vi.stubEnv('APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED', 'false')
  await expect(bindNativeChatReply('CLAUDE_CODE', model)).rejects.toThrow(/supported runtime/)
})

it('uses one verified Grok Build account for selected-model Chat and Journey, fences account changes and reopens cleanly', async () => {
  let account: number | undefined
  const model = 'cursor-example-model'
  const auth = vi.fn<CursorCli['auth']>(async command => {
    if (command === 'login') account = 123
    if (command === 'logout') account = undefined
    return {
      exitCode: 0,
      output: JSON.stringify({
        status: account ? 'authenticated' : 'unauthenticated',
        isAuthenticated: Boolean(account),
        hasAccessToken: Boolean(account),
        hasRefreshToken: Boolean(account),
        userInfo: account ? { userId: account } : undefined,
      }),
    }
  })
  fixtures.cursorModels.mockResolvedValue([{ value: model, label: 'Grok Build model' }])
  fixtures.cursorTurn.mockImplementation(async (_child, _cwd, _signal, request) => {
    if (!request.onChatText) return '{"role":"analysis"}'
    request.onChatText('Chat ')
    request.onChatText('fixture')
    return 'Chat fixture'
  })
  const lookup = (async task => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams
    try {
      return await task(child, '/synthetic')
    } finally {
      child.emit('close', 0, null)
    }
  }) satisfies CursorCli['lookup']
  const resolve = async () => ({ bundleSha256: 'b'.repeat(64), auth, lookup })
  fixtures.cursor = createCursorConnection(resolve)
  await expect(bindNativeChatReply('CURSOR', model)).rejects.toThrow(/check grok build/i)
  await fixtures.cursor.signIn()
  await vi.waitFor(async () => expect(await fixtures.cursor.status()).toMatchObject({ state: 'connected' }))
  fixtures.cursor = createCursorConnection(resolve)
  const chat = await bindNativeChatReply('CURSOR', model)
  const journey = await bindManagedJourneySender('CURSOR', { managedWorkerModel: model })
  const chunks: string[] = []
  await expect(chat('Fresh typed text', new AbortController().signal, text => chunks.push(text))).resolves.toEqual({
    status: 'completed',
    text: 'Chat fixture',
  })
  expect(chunks).toEqual(['Chat ', 'fixture'])
  await expect(journey.run('Journey evidence', { type: 'object' })).resolves.toEqual('{"role":"analysis"}')
  expect(auth.mock.calls.filter(([command]) => command === 'login')).toHaveLength(1)
  expect(fixtures.cursorTurn.mock.calls.map(([, , , request]) => request.model)).toEqual([model, model])
  expect(journey.cleanupVerified('attempt')).toBe(true)
  await expect(bindNativeChatReply('CURSOR', 'unlisted-model')).rejects.toThrow(/selected.*model is unavailable/i)
  const stale = await bindNativeChatReply('CURSOR', model)
  account = 456
  await expect(stale('Never sent to replacement account', new AbortController().signal)).rejects.toThrow(
    /connect grok build/i,
  )
  expect(fixtures.cursorTurn).toHaveBeenCalledTimes(2)
  await fixtures.cursor.signOut()
  await fixtures.cursor.signIn()
  await vi.waitFor(async () => expect(await fixtures.cursor.status()).toMatchObject({ state: 'connected' }))
  expect(await readNativeChatReplyModels('CURSOR')).toMatchObject({ state: 'available' })
})
