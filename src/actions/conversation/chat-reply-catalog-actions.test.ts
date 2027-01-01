import { afterEach, expect, it, vi } from 'vitest'
import { prepareChatReplySelection, readChatReplyCatalog } from './chat-reply-catalog-actions'
const f = vi.hoisted(() => ({
  select: vi.fn(),
  choices: vi.fn(),
  active: vi.fn(async () => ({ id: 'project' })),
  review: vi.fn(() => false),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: f.active }))
vi.mock('@/services/conversation/chat-readiness', () => ({ chatReadiness: { select: f.select } }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readCurrentManagedJourneyProviderChoices: f.choices,
}))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({ isChatGptReviewMode: f.review }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
it('only warms validated Grok selections in the active project with live Chat control', async () => {
  const choice = { provider: 'CURSOR', model: 'default[]' }

  f.review.mockReturnValueOnce(true)
  await prepareChatReplySelection('project', choice)
  await prepareChatReplySelection('other', choice)
  await prepareChatReplySelection('project', { ...choice, extra: true })
  await prepareChatReplySelection('project', { provider: 'CLAUDE_CODE', model: 'opus' })
  expect(f.select).not.toHaveBeenCalled()
  await prepareChatReplySelection('project', choice)
  expect(f.select).toHaveBeenCalledWith('project', choice)
})

it('keeps setup requirements ahead of cached chat models', async () => {
  f.choices.mockResolvedValueOnce({
    readiness: { CHATGPT: { state: 'sign_in' }, CLAUDE_CODE: { state: 'install' } },
    availableModels: { CHATGPT: [{ value: 'old', label: 'Old' }] },
    refreshing: false,
  })
  expect(await readChatReplyCatalog('project')).toMatchObject({
    CHATGPT: { state: 'sign_in', models: [] },
    CLAUDE_CODE: { state: 'install', models: [] },
  })
})

it('distinguishes an empty observed catalog from an unknown catalog during refresh', async () => {
  f.choices.mockResolvedValueOnce({ readiness: {}, availableModels: { CHATGPT: [] }, refreshing: true })
  expect(await readChatReplyCatalog('project')).toMatchObject({
    CHATGPT: { state: 'available', models: [] },
    CLAUDE_CODE: { state: 'unavailable', models: [] },
    refreshing: true,
  })
})
