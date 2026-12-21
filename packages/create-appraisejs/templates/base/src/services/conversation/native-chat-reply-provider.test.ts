import { grokFixture } from '@/test/grok-sdk-fixture'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { bindManagedJourneySender } from '@/services/coordinator/app-managed-provider-sender'
import type { ClaudeCodeCli } from '@/services/provider-connection/claude-code-cli'
import { createClaudeCodeConnection } from '@/services/provider-connection/claude-code-connection-service'
import { createCursorConnection } from '@/services/provider-connection/cursor-connection-service'

import { bindNativeChatReply, readNativeChatReplyModels } from './native-chat-reply-provider'

const fixtures = vi.hoisted(() => ({
  claude: {} as ReturnType<typeof createClaudeCodeConnection>,
  cursor: {} as ReturnType<typeof createCursorConnection>,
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
  await expect(chat('Fresh typed text', new AbortController().signal, text => chunks.push(text))).resolves.toEqual({
    status: 'completed',
    text: 'Chat fixture',
  })
  expect(chunks).toEqual(['Chat ', 'fixture'])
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
  const { connection, login, me, output, create } = grokFixture()
  const model = 'fixture'
  fixtures.cursor = connection
  await expect(bindNativeChatReply('CURSOR', model)).rejects.toThrow(/check grok build/i)
  await fixtures.cursor.signIn('browser')
  await vi.waitFor(async () => expect(await fixtures.cursor.status()).toMatchObject({ state: 'connected' }))
  const chat = await bindNativeChatReply('CURSOR', model)
  const journey = await bindManagedJourneySender('CURSOR', { managedWorkerModel: model })
  const chunks: string[] = []
  await expect(chat('Fresh typed text', new AbortController().signal, text => chunks.push(text))).resolves.toEqual({
    status: 'completed',
    text: 'Chat fixture',
  })
  expect(chunks).toEqual(['Chat ', 'fixture'])
  output.chunks = ['[Journey up', 'date]Preparing criteria[/Journey update]', '{"role":"analysis"}']
  const progress = vi.fn()
  await expect(
    journey.run('Journey evidence', { type: 'object' }, { attemptId: 'test', reportProgress: progress }),
  ).resolves.toEqual('{"role":"analysis"}')
  expect(progress).toHaveBeenCalledWith({ kind: 'COMMENTARY', text: 'Preparing criteria' })
  expect(login).toHaveBeenCalledOnce()
  expect(create).toHaveBeenNthCalledWith(2, expect.objectContaining({ model: { id: model } }))
  expect(journey.cleanupVerified('attempt')).toBe(true)
  await expect(bindNativeChatReply('CURSOR', 'unlisted-model')).rejects.toThrow(/selected.*model is unavailable/i)
  const stale = await bindNativeChatReply('CURSOR', model)
  me.mockResolvedValue({ userId: 456 })
  await expect(stale('Never sent to replacement account', new AbortController().signal)).rejects.toThrow(
    /connect grok build/i,
  )
  expect(create).toHaveBeenCalledTimes(2)
  await fixtures.cursor.signOut()
  await fixtures.cursor.signIn('browser')
  await vi.waitFor(async () => expect(await fixtures.cursor.status()).toMatchObject({ state: 'connected' }))
  expect(await readNativeChatReplyModels('CURSOR')).toMatchObject({ state: 'available' })
})
