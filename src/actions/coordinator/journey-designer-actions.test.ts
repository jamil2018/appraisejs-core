import { beforeEach, expect, it, vi } from 'vitest'
import { saveJourneyDesignerAction } from './journey-designer-actions'
const mock = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn(), schedule: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: mock.refresh }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: 'local' }) }))
vi.mock('@/services/coordinator/journey-design-service', () => ({ saveJourneyDesigner: mock.save }))
vi.mock('@/services/coordinator/app-managed-progression-service', () => ({
  scheduleAppManagedJourneyContinuation: mock.schedule,
}))
const input = {
  journeyId: 'j',
  projectId: 'local',
  version: 1,
  expectedStateHash: 'sha256:' + 'a'.repeat(64),
  command: { type: 'resume' },
}
beforeEach(() => vi.clearAllMocks())
it('resolves project authority before any design action and refuses client-injected observations', async () => {
  for (const bad of [
    { projectId: 'other' },
    { observation: 'made up' },
    {
      command: {
        type: 'answer',
        questionId: 'q',
        note: '',
        choice: 'Expected change',
        replacement: {
          kind: 'fill',
          id: 'header',
          region: 'main',
          query: 'Plum',
          requirementIds: ['header'],
          route: '/explore',
        },
      },
    },
    { command: { type: 'authorize', allowSearch: true, probes: [] } },
  ]) {
    expect((await saveJourneyDesignerAction({ ...input, ...bad })).success).toBe(false)
  }
  expect(mock.save).not.toHaveBeenCalled()
  expect(mock.schedule).not.toHaveBeenCalled()
})
it('binds a resume to the server project, state and version and schedules only on success', async () => {
  mock.save.mockRejectedValueOnce(new Error('private sample'))
  expect(JSON.stringify(await saveJourneyDesignerAction(input))).not.toContain('private sample')
  expect(mock.refresh).not.toHaveBeenCalled()
  expect((await saveJourneyDesignerAction(input)).success).toBe(true)
  expect(mock.save).toHaveBeenLastCalledWith({
    journeyId: 'j',
    targetProjectId: 'local',
    version: 1,
    expectedStateHash: input.expectedStateHash,
    command: input.command,
  })
  expect(mock.refresh).toHaveBeenCalledWith('/quality-journeys/j')
  expect(mock.schedule).toHaveBeenCalledTimes(1)
})
