import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ scope: vi.fn(), save: vi.fn(), revalidate: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.scope }))
vi.mock('@/services/report/failure-explanation', () => ({ saveReportFailureExplanation: mocks.save }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

import { ServiceError } from '@/services/shared/errors'
import { explainReportFailureAction } from './failure-explanation-action'

const request = {
  projectId: 'project-1',
  reportId: 'report-1',
  reportStepId: 'step-1',
  expectedEvidenceKey: 'sha256:' + 'a'.repeat(64),
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.scope.mockResolvedValue({ id: 'project-1' })
})

it('saves only the displayed report step and evidence key in the active project', async () => {
  mocks.save.mockResolvedValue({ status: 'saved' })
  expect(await explainReportFailureAction(request)).toMatchObject({ success: true })
  expect(mocks.scope).toHaveBeenCalledWith()
  expect(mocks.save).toHaveBeenCalledWith({
    targetProjectId: 'project-1',
    reportId: 'report-1',
    reportStepId: 'step-1',
    expectedEvidenceKey: request.expectedEvidenceKey,
  })
  expect(mocks.revalidate).toHaveBeenCalledWith('/reports/report-1')
})

it('rejects client-supplied explanatory text and foreign project scope', async () => {
  expect(await explainReportFailureAction({ ...request, observed: 'a different outcome' })).toMatchObject({
    status: 400,
  })
  expect(await explainReportFailureAction({ ...request, projectId: 'project-2' })).toMatchObject({ status: 409 })
  expect(mocks.save).not.toHaveBeenCalled()
})

it('surfaces an evidence conflict without retrying against a different revision', async () => {
  mocks.save.mockRejectedValue(new ServiceError('The evidence changed.', 'CONFLICT', 409))
  expect(await explainReportFailureAction(request)).toMatchObject({
    success: false,
    status: 409,
    error: 'The evidence changed.',
  })
  expect(mocks.save).toHaveBeenCalledTimes(1)
})
