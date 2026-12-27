import { beforeEach, describe, expect, it, vi } from 'vitest'
import { historicalRerunAction } from './historical-rerun-action'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  submit: vi.fn(),
  fromChat: vi.fn(),
  finish: vi.fn(),
  after: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('next/server', () => ({ after: mocks.after }))
vi.mock('@/services/conversation/chat-historical-rerun', () => ({ startChatRerun: mocks.fromChat }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/test-run/historical-rerun-service', () => ({
  startReviewedRerun: mocks.submit,
  finishRerun: mocks.finish,
}))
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

  it('starts a chat rerun only through its saved review', async () => {
    const chat = {
      messageId: 'ce6e10c6-0a25-4b98-ba5a-6000300c992e',
      conversationId: 'a6f910c6-0a25-4b98-ba5a-6000300c992e',
    }
    mocks.fromChat.mockRejectedValue(new Error('stale'))
    expect(await historicalRerunAction({ ...scope, chat })).toMatchObject({ status: 'error' })
    expect(mocks.fromChat).toHaveBeenCalledWith({
      ...chat,
      targetProjectId: 'project-a',
      testRunId: 'run-1',
      reviewHash: scope.reviewHash,
    })
    expect(mocks.submit).not.toHaveBeenCalled()
  })

  it('answers before the page check of an inspected Journey runs', async () => {
    const work = vi.fn()
    mocks.submit.mockResolvedValue({ status: 'started', successorRunId: 'successor-2', work })
    expect(await historicalRerunAction(scope)).toEqual({ status: 'started', successorRunId: 'successor-2' })
    expect(mocks.finish).not.toHaveBeenCalled()
    await mocks.after.mock.calls[0][0]()
    expect(mocks.finish).toHaveBeenCalledWith(work)
    expect(mocks.revalidate).toHaveBeenCalledWith('/test-runs/run-1')
  })
})
