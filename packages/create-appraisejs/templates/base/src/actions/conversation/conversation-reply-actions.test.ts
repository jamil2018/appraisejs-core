import { beforeEach, expect, it, vi } from 'vitest'

import {
  chatReplyCancellation,
  chatReplyProgress,
  type ChatReplyProgress,
} from '@/services/conversation/chat-reply-progress'

import { replyToPlainConversationMessage } from './conversation-reply-actions'

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  titleSignal: vi.fn(),
  rename: vi.fn(),
  currentTurn: vi.fn(),
  unsent: vi.fn(),
  dispatch: vi.fn(),
  lost: vi.fn(),
  stopped: vi.fn(),
  profile: vi.fn(),
  reviewMode: vi.fn(),
  append: vi.fn(),
  complete: vi.fn(),
  ask: vi.fn(),
  bind: vi.fn(),
}))

vi.mock('@/services/conversation/native-chat-reply-provider', () => ({
  bindNativeChatReply: async (_provider: string, _model: string, ready: () => void) => {
    ready()
    return Object.assign(mocks.ask, { identity: { accountFingerprint: 'fixture', bundleSha256: 'bundle' } })
  },
}))
vi.mock('@/services/conversation/chat-journal', () => ({
  chatJournal: () => ({
    unsent: mocks.unsent,
    dispatch: mocks.dispatch,
    complete: mocks.complete,
    lost: mocks.lost,
    requestStop: async () => true,
    stopped: mocks.stopped,
  }),
}))
vi.mock('next/server', () => ({ after: mocks.after }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/config/db-config', () => ({
  default: {
    projectConversation: { updateMany: mocks.rename, findFirst: async () => ({ id: 'scoped' }) },
    chatTurn: { findFirst: mocks.currentTurn },
  },
}))
vi.mock('@/services/conversation/conversation-service', () => ({
  appendConversationTurn: mocks.append,
}))
vi.mock('@/services/conversation/chatgpt-reply-provider', () => ({ bindChatGptPlainReply: mocks.bind }))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => !mocks.reviewMode(),
  isChatGptReviewMode: mocks.reviewMode,
  chatGptConnection: { readLookupProfile: mocks.profile, background: { titleSignal: mocks.titleSignal } },
}))

const input = {
  targetProjectId: 'b26672b9-1ab5-4fc5-b64f-9f7437fc41e6',
  conversationId: '69f37126-5f30-4477-9ad8-2f58b41a9d46',
  idempotencyKey: '55f53aee-db60-4ba7-9311-5018c01f341c',
  content: 'How should I test a confirmation page?',
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.currentTurn.mockResolvedValue({ message: { ordinal: 2 } })
  mocks.unsent.mockResolvedValue(true)
  mocks.dispatch.mockResolvedValue(true)
  mocks.complete.mockResolvedValue(true)
  mocks.bind.mockResolvedValue({ status: 'ready', send: mocks.ask })
})

const selection = { provider: 'CHATGPT', model: 'gpt-6.1-sol' } as const
const saved = {
  conversation: { id: input.conversationId },
  messages: [{ role: 'APPRAISE', id: 'reserved-reply' }],
}

it('keeps disconnected drafts unsaved and dispatches only the typed message and selected model after connection', async () => {
  await expect(replyToPlainConversationMessage(input, selection)).rejects.toThrow(/connect/i)
  expect(mocks.append).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()

  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.append.mockResolvedValue(saved)
  mocks.ask.mockResolvedValue({ status: 'completed', text: 'Check the visible receipt identifier.' })
  await expect(replyToPlainConversationMessage(input, selection)).resolves.toEqual(saved)
  expect(mocks.append).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: input.conversationId,
      replySelection: selection,
      plainProviderReply: true,
    }),
  )
  expect(mocks.bind).toHaveBeenCalledWith(expect.any(Function), expect.any(AbortSignal), selection.model)
  expect(mocks.ask).toHaveBeenCalledWith(
    input.content,
    expect.any(AbortSignal),
    expect.any(Function),
    expect.any(Object),
    expect.any(Function),
  )
  expect(mocks.complete).toHaveBeenCalledWith(
    'ChatGPT reply · gpt-6.1-sol\n\nCheck the visible receipt identifier.',
    [],
  )
})

it('marks the saved turn unsent without dispatch when history cannot be read', async () => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.append.mockResolvedValue(saved)
  mocks.currentTurn.mockRejectedValueOnce(new Error('History unavailable'))
  await expect(replyToPlainConversationMessage(input, selection)).resolves.toEqual(saved)
  expect(mocks.unsent).toHaveBeenCalledWith(false)
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()
})

it('reports review unavailability before reading the account or dispatching', async () => {
  mocks.reviewMode.mockReturnValue(true)
  await expect(replyToPlainConversationMessage(input, selection)).rejects.toThrow(/unavailable in this review/)
  expect(mocks.profile).not.toHaveBeenCalled()
  expect(mocks.append).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()
})

it('reports unconfirmed receipt and does not dispatch a replayed saved request', async () => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.append.mockResolvedValueOnce(saved).mockResolvedValueOnce({ ...saved, replayed: true })
  mocks.ask.mockRejectedValue(new Error('sensitive diagnostic'))
  await replyToPlainConversationMessage(input, selection)
  await replyToPlainConversationMessage(input, selection)
  expect(mocks.ask).toHaveBeenCalledOnce()
  expect(mocks.lost).toHaveBeenCalledOnce()
  expect(mocks.complete).not.toHaveBeenCalled()
})

it('preserves the draft when the selected model cannot be dispatched', async () => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.bind.mockResolvedValue({ status: 'model_unavailable' })
  await expect(replyToPlainConversationMessage(input, selection)).rejects.toThrow(/selected model is unavailable/i)
  expect(mocks.append).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()
})

it('settles a disconnected ChatGPT turn without redispatching the saved key', async () => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.append.mockResolvedValueOnce(saved).mockResolvedValueOnce({ ...saved, replayed: true })
  mocks.ask.mockResolvedValue({ status: 'connect' })
  await replyToPlainConversationMessage(input, selection)
  await replyToPlainConversationMessage(input, selection)
  expect(mocks.lost).toHaveBeenCalledWith(expect.stringMatching(/ChatGPT disconnected/))
  expect(mocks.dispatch).toHaveBeenCalledOnce()
  expect(mocks.ask).toHaveBeenCalledOnce()
})

it('commits grounded ChatGPT cards with their verified local source', async () => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.append.mockResolvedValue(saved)
  const records = [{ kind: 'TEST_CASE', id: 'case', title: 'Test' }]
  mocks.ask.mockResolvedValue({ status: 'grounded', text: 'Local result', records })
  await replyToPlainConversationMessage(input, selection)
  expect(mocks.complete).toHaveBeenCalledWith('Local result', records)
})

it.each(['CHATGPT', 'CLAUDE_CODE', 'CURSOR'] as const)(
  'streams %s previews before saving only the terminal answer',
  async provider => {
    mocks.profile.mockResolvedValue({ key: 'fixture' })
    const events: ChatReplyProgress[] = []
    mocks.append.mockResolvedValue(saved)
    mocks.ask.mockImplementation(async (_content, _signal, emit) => {
      emit('First')
      expect(events.at(-1)).toEqual({ kind: 'delta', text: 'First' })
      expect(mocks.complete).not.toHaveBeenCalled()
      emit(' second')
      return { status: 'completed', text: 'First second' }
    })
    await chatReplyProgress.run(
      event => events.push(event),
      () => replyToPlainConversationMessage(input, { provider, model: 'test' }),
    )
    expect(events.map(e => e.kind)).toEqual(['waiting', 'delta', 'delta', 'settled'])
    expect(mocks.append).toHaveBeenCalledWith(expect.objectContaining({ chatGeneration: expect.any(String) }))
    expect(mocks.dispatch).toHaveBeenCalledOnce()
    expect(mocks.complete).toHaveBeenCalledOnce()
    expect(mocks.complete.mock.calls[0][0]).toMatch(/reply · test\n\nFirst second$/)
  },
)

it.each(['CHATGPT', 'CLAUDE_CODE', 'CURSOR'] as const)('discards partial and late %s text on Stop', async provider => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  const events: ChatReplyProgress[] = []
  const stop = new AbortController()
  mocks.append.mockResolvedValue(saved)
  mocks.ask.mockImplementation(async (_content, signal, emit) => {
    emit('preview')
    stop.abort()
    await new Promise<void>(resolve =>
      signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true }),
    )
    emit('late')
    return { status: 'completed', text: 'late' }
  })
  await chatReplyCancellation.run(stop.signal, () =>
    chatReplyProgress.run(
      event => events.push(event),
      () => replyToPlainConversationMessage(input, { provider, model: 'test' }),
    ),
  )
  expect(events.slice(-2)).toEqual([
    { kind: 'delta', text: 'preview' },
    { kind: 'settled', failed: true },
  ])
  expect(mocks.ask.mock.calls[0][1].aborted).toBe(true)
  expect(mocks.stopped).toHaveBeenCalledWith('unknown')
  expect(mocks.complete).not.toHaveBeenCalled()
})

it.each([
  { ordinal: 1, permission: undefined },
  { ordinal: 3, permission: new AbortController().signal },
])(
  'keeps the local title without scheduling another plan request at message $ordinal',
  async ({ ordinal, permission }) => {
    mocks.profile.mockResolvedValue({ key: 'fixture' })
    mocks.titleSignal.mockReturnValue(permission)
    const conversation = { ...saved.conversation, targetProjectId: input.targetProjectId, title: 'Chat' }
    mocks.append.mockResolvedValue({ conversation, messages: [{ role: 'USER', ordinal }, ...saved.messages] })
    mocks.ask.mockResolvedValueOnce({ status: 'completed', text: 'Check the receipt.' })
    await replyToPlainConversationMessage(input, selection)
    expect(mocks.ask).toHaveBeenCalledOnce()
    expect(mocks.complete).toHaveBeenCalledOnce()
    expect(mocks.after).not.toHaveBeenCalled()
    expect(mocks.rename).not.toHaveBeenCalled()
  },
)

it.each([false, true])('uses the captured title permission after the reply (revoked: %s)', async revoked => {
  const permission = new AbortController()
  mocks.titleSignal.mockReturnValue(permission.signal)
  mocks.profile.mockResolvedValue({ key: 'fixture', grantId: 'grant' })
  const conversation = { ...saved.conversation, targetProjectId: input.targetProjectId, title: 'Confirmation tests' }
  mocks.append.mockResolvedValue({ conversation, messages: [{ role: 'USER', ordinal: 1 }, ...saved.messages] })
  mocks.ask
    .mockResolvedValueOnce({ status: 'completed', text: 'Check the receipt.' })
    .mockResolvedValueOnce({ status: 'completed', text: 'Confirmation page test plan' })
  await replyToPlainConversationMessage(input, selection)
  expect(mocks.titleSignal).toHaveBeenCalledWith('grant', 'fixture')
  expect(mocks.after).toHaveBeenCalledOnce()
  if (revoked) permission.abort()
  await mocks.after.mock.calls[0][0]()
  expect(mocks.ask).toHaveBeenCalledTimes(revoked ? 1 : 2)
  expect(mocks.rename).toHaveBeenCalledTimes(revoked ? 0 : 1)
  if (!revoked)
    expect(mocks.ask).toHaveBeenLastCalledWith(expect.stringContaining(input.content), expect.any(AbortSignal))
})
