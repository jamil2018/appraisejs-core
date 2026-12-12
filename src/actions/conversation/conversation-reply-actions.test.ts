import { beforeEach, expect, it, vi } from 'vitest'

import {
  chatReplyCancellation,
  chatReplyProgress,
  type ChatReplyProgress,
} from '@/services/conversation/chat-reply-progress'
import type { ConversationTurn } from '@/services/conversation/conversation-service'

import { isRetryableConversationReply, replyToPlainConversationMessage } from './conversation-reply-actions'

const mocks = vi.hoisted(() => ({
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
    return mocks.ask
  },
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/config/db-config', () => ({ default: { projectConversationMessage: { updateMany: mocks.complete } } }))
vi.mock('@/services/conversation/conversation-service', () => ({
  appendConversationTurn: mocks.append,
}))
vi.mock('@/services/conversation/chatgpt-reply-provider', () => ({ bindChatGptPlainReply: mocks.bind }))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => !mocks.reviewMode(),
  isChatGptReviewMode: mocks.reviewMode,
  chatGptConnection: { readLookupProfile: mocks.profile },
}))

const input = {
  targetProjectId: 'b26672b9-1ab5-4fc5-b64f-9f7437fc41e6',
  conversationId: '69f37126-5f30-4477-9ad8-2f58b41a9d46',
  idempotencyKey: '55f53aee-db60-4ba7-9311-5018c01f341c',
  content: 'How should I test a confirmation page?',
}

beforeEach(() => {
  vi.resetAllMocks()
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
    undefined,
    expect.any(Object),
    expect.any(Function),
  )
  expect(mocks.complete).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ id: 'reserved-reply', conversationId: input.conversationId }),
      data: { content: 'ChatGPT reply\n\nCheck the visible receipt identifier.' },
    }),
  )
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
  expect(mocks.complete).toHaveBeenCalledOnce()
  expect(mocks.complete).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { content: expect.stringMatching(/did not confirm.*saved/) },
    }),
  )
})

it('preserves the draft when the selected model cannot be dispatched', async () => {
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.bind.mockResolvedValue({ status: 'model_unavailable' })
  await expect(replyToPlainConversationMessage(input, selection)).rejects.toThrow(/selected model is unavailable/i)
  expect(mocks.append).not.toHaveBeenCalled()
  expect(mocks.ask).not.toHaveBeenCalled()
})

it('reuses the saved reply slot when the user retries after a known connection rejection', async () => {
  const sameTurn = {
    ...saved,
    replayed: true,
    messages: [
      {
        id: 'reserved-reply',
        role: 'APPRAISE' as const,
        content:
          'ChatGPT disconnected while sending. This message is saved. Reconnect in Integrations → AI providers and retry.',
      },
    ],
  } as ConversationTurn
  mocks.profile.mockResolvedValue({ key: 'fixture' })
  mocks.append.mockResolvedValue(saved)
  mocks.ask
    .mockResolvedValueOnce({ status: 'connect' })
    .mockResolvedValueOnce({ status: 'completed', text: 'Recovered' })
  mocks.complete.mockResolvedValue({ count: 1 })
  await expect(replyToPlainConversationMessage(input, selection)).rejects.toThrow(/retry this saved message/)
  await replyToPlainConversationMessage(input, selection, sameTurn)
  expect(mocks.append).toHaveBeenCalledOnce()
  expect(mocks.ask).toHaveBeenCalledTimes(2)
  expect(mocks.complete).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ id: 'reserved-reply' }),
      data: { content: 'ChatGPT reply\n\nRecovered' },
    }),
  )
})

it.each(['Cursor', 'Grok Build'])('recognizes saved %s connection failures only for Grok Build', name => {
  const turn = {
    ...saved,
    messages: [
      {
        id: 'reserved-reply',
        role: 'APPRAISE',
        content:
          name +
          ' disconnected while sending. This message is saved. Reconnect in Integrations → AI providers and retry.',
      },
    ],
  } as ConversationTurn
  expect(isRetryableConversationReply(turn, { provider: 'CURSOR', model: 'default[]' })).toBe(true)
  expect(isRetryableConversationReply(turn, selection)).toBe(false)
})

it.each(['CLAUDE_CODE', 'CURSOR'] as const)(
  'streams %s previews before saving only the terminal answer',
  async provider => {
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
    expect(events.map(e => e.kind)).toEqual(['preparing', 'preparing', 'waiting', 'delta', 'delta', 'settled'])
    expect(mocks.complete).toHaveBeenCalledOnce()
    expect(mocks.complete.mock.calls[0][0].data.content).toMatch(/reply\n\nFirst second$/)
  },
)

it.each(['CLAUDE_CODE', 'CURSOR'] as const)('discards partial and late %s text on Stop', async provider => {
  const events: ChatReplyProgress[] = []
  const stop = new AbortController()
  mocks.append.mockResolvedValue(saved)
  mocks.ask.mockImplementation(async (_content, signal, emit) => {
    emit('preview')
    stop.abort()
    expect(signal.aborted).toBe(true)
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
  expect(mocks.complete.mock.calls[0][0].data.content).toMatch(/^Appraise stopped/)
})
