import { afterEach, expect, it, vi } from 'vitest'
import { prepareChatReplySelection } from './chat-reply-catalog-actions'
const f = vi.hoisted(() => ({
  select: vi.fn(),
  active: vi.fn(async () => ({ id: 'project' })),
  review: vi.fn(() => false),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: f.active }))
vi.mock('@/services/conversation/chat-readiness', () => ({ chatReadiness: { select: f.select } }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({}))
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
