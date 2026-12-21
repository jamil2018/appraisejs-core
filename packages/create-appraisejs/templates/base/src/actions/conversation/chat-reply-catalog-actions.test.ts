import { afterEach, expect, it, vi } from 'vitest'
import { redirect } from 'next/navigation'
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

it('returns the unavailable catalog when project or provider checks fail without exposing internal errors', async () => {
  f.active.mockRejectedValueOnce(new Error('private-project-sentinel'))
  expect(await readChatReplyCatalog('project')).toBeUndefined()
  f.choices.mockRejectedValueOnce(new Error('private-provider-sentinel'))
  expect(await readChatReplyCatalog('project')).toBeUndefined()
})

it('keeps reply preparation advisory when project or readiness checks fail', async () => {
  const choice = { provider: 'CURSOR', model: 'default[]' }
  f.active.mockRejectedValueOnce(new Error('private-project-sentinel'))
  await expect(prepareChatReplySelection('project', choice)).resolves.toBeUndefined()
  f.select.mockImplementationOnce(() => {
    throw new Error('private-readiness-sentinel')
  })
  await expect(prepareChatReplySelection('project', choice)).resolves.toBeUndefined()
  expect(f.select).toHaveBeenCalledOnce()
})

it('preserves Next redirect control flow from either action', async () => {
  f.active.mockImplementationOnce(async () => redirect('/synthetic-catalog'))
  await expect(readChatReplyCatalog('project')).rejects.toMatchObject({
    digest: expect.stringContaining('NEXT_REDIRECT'),
  })
  f.active.mockImplementationOnce(async () => redirect('/synthetic-preparation'))
  await expect(prepareChatReplySelection('project', { provider: 'CURSOR', model: 'default[]' })).rejects.toMatchObject({
    digest: expect.stringContaining('NEXT_REDIRECT'),
  })
})
