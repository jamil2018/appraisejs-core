import { beforeEach, describe, expect, it, vi } from 'vitest'
import { historicalRerunAction } from './historical-rerun-action'

const mocks = vi.hoisted(() => ({ project: vi.fn(), submit: vi.fn(), verify: vi.fn(), revalidate: vi.fn() }))
vi.mock('@/services/conversation/chat-historical-rerun', () => ({ verifySavedChatRerun: mocks.verify }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/test-run/historical-rerun-service', () => ({ submitHistoricalRerun: mocks.submit }))
const scope = { testRunId: 'run-1', projectId: 'project-a', reviewHash: `sha256:${'a'.repeat(64)}` }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-a' })
})

describe('historical run action', () => {
  it.each([{ projectId: 'project-b' }, { selectedScenarioRevisionIds: ['latest'] }, { browserEngine: 'FIREFOX' }])(
    'rejects a different displayed project or caller-selected run scope',
    async replacement => {
      expect(await historicalRerunAction({ ...scope, ...replacement })).toMatchObject({ status: 'error' })
      expect(mocks.submit).not.toHaveBeenCalled()
    },
  )

  it('requires a scoped saved chat review for both the request and confirmation', async () => {
    const chat = {
      messageId: 'ce6e10c6-0a25-4b98-ba5a-6000300c992e',
      conversationId: 'a6f910c6-0a25-4b98-ba5a-6000300c992e',
    }
    mocks.verify.mockRejectedValue(new Error('stale'))
    for (const permission of [undefined, { executionConsentId: 'consent', scopeHash: `sha256:${'b'.repeat(64)}` }]) {
      expect(await historicalRerunAction({ ...scope, chat, permission })).toMatchObject({ status: 'error' })
    }
    expect(mocks.verify).toHaveBeenCalledTimes(2)
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('forwards the exact scope and fresh consent only for a scoped request', async () => {
    const permission = { executionConsentId: 'consent-2', scopeHash: `sha256:${'b'.repeat(64)}` }
    mocks.submit.mockResolvedValue({ status: 'started', successorRunId: 'successor-2' })
    expect(await historicalRerunAction({ ...scope, permission })).toMatchObject({ successorRunId: 'successor-2' })
    expect(mocks.project).toHaveBeenCalledWith()
    expect(mocks.submit).toHaveBeenCalledWith({
      targetProjectId: 'project-a',
      testRunId: 'run-1',
      reviewHash: scope.reviewHash,
      permission,
    })
    expect(mocks.revalidate).toHaveBeenCalledWith('/test-runs/run-1')
  })
})
