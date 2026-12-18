import { beforeEach, expect, it, vi } from 'vitest'
import { reviewJourneyRegressions } from './regression-actions'

const mocks = vi.hoisted(() => ({ active: vi.fn(), scan: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.active }))
vi.mock('@/services/reconciliation/journey-regressions', () => ({ journeyRegressions: mocks.scan }))
const input = { projectId: 'project-1', brief: { objective: 'Test Search' } }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.active.mockResolvedValue({ id: input.projectId })
})
it('scans the active project and preserves an empty result', async () => {
  mocks.scan.mockResolvedValue({ options: [] })
  expect(await reviewJourneyRegressions(input)).toEqual({ options: [] })
  expect(mocks.scan).toHaveBeenCalledWith(input.projectId, input.brief)
})
it('rejects malformed or mismatched project requests before scanning', async () => {
  expect(await reviewJourneyRegressions({ ...input, brief: {} })).toBeNull()
  expect(mocks.active).not.toHaveBeenCalled()
  mocks.active.mockResolvedValue({ id: 'other' })
  expect(await reviewJourneyRegressions(input)).toBeNull()
  expect(mocks.scan).not.toHaveBeenCalled()
})
it('distinguishes an unavailable scan from no affected cases', async () => {
  mocks.scan.mockRejectedValue(new Error('History changed'))
  expect(await reviewJourneyRegressions(input)).toBeNull()
})
