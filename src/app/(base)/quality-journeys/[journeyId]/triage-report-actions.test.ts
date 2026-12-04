import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  approve: vi.fn(),
  journey: vi.fn(),
  project: vi.fn(),
  revalidate: vi.fn(),
  revision: vi.fn(),
  schedule: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/coordinator/quality-journey-service', () => ({ getQualityJourney: mocks.journey }))
vi.mock('@/services/coordinator/app-managed-progression-service', () => ({
  scheduleAppManagedJourneyContinuation: mocks.schedule,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/services/coordinator/quality-journey-triage-service', () => ({
  approveQualityJourneyRemediation: mocks.approve,
  requestQualityJourneyReportRevision: mocks.revision,
}))

import { qualityJourneyTriageReviewAction } from './triage-report-actions'

const input = {
  journeyId: 'journey-1',
  reportRevisionId: 'report-1',
  expectedReportHash: `sha256:${'a'.repeat(64)}`,
  expectedStateHash: `sha256:${'b'.repeat(64)}`,
  idempotencyKey: 'review-1',
  feedback: 'Review the complete report.',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.project.mockResolvedValue({ id: 'target-1' })
  mocks.revision.mockResolvedValue({ id: 'review-1' })
  mocks.approve.mockResolvedValue({ id: 'review-1', successorCycleId: 'correction-1' })
  mocks.journey.mockResolvedValue({
    journey: { stage: 'AUTOMATION', activeCycleId: 'correction-1', stateHash: `sha256:${'c'.repeat(64)}` },
  })
})

describe('Journey triage review UI authority', () => {
  it('binds a full-report revision request to the active project', async () => {
    expect(await qualityJourneyTriageReviewAction('revision', input)).toMatchObject({ success: true })
    expect(mocks.revision).toHaveBeenCalledWith(
      { ...input, targetProjectId: 'target-1' },
      undefined,
      trustedHumanCoordinatorSession,
    )
    expect(mocks.revalidate).toHaveBeenCalledWith('/quality-journeys/journey-1')
  })
  it('uses the same exact report review envelope for remediation approval', async () => {
    expect(await qualityJourneyTriageReviewAction('approve', input)).toMatchObject({ success: true })
    expect(mocks.approve).toHaveBeenCalledWith(
      { ...input, targetProjectId: 'target-1' },
      undefined,
      trustedHumanCoordinatorSession,
    )
  })
  it('approves and queues the exact current correction without typed feedback', async () => {
    const approval = { ...input, feedback: undefined }
    expect(await qualityJourneyTriageReviewAction('approve', approval)).toMatchObject({ success: true })
    expect(mocks.approve).toHaveBeenCalledWith(
      { ...approval, targetProjectId: 'target-1', feedback: 'Approved the proposed test correction.' },
      undefined,
      trustedHumanCoordinatorSession,
    )
    expect(mocks.schedule).toHaveBeenCalledWith({
      journeyId: 'journey-1',
      targetProjectId: 'target-1',
      expectedStateHash: `sha256:${'c'.repeat(64)}`,
    })
  })

  it('does not wake a different correction cycle when replaying approval', async () => {
    mocks.journey.mockResolvedValueOnce({
      journey: { stage: 'AUTOMATION', activeCycleId: 'other-cycle', stateHash: input.expectedStateHash },
    })
    expect(await qualityJourneyTriageReviewAction('approve', input)).toMatchObject({ success: true })
    expect(mocks.schedule).not.toHaveBeenCalled()
  })

  it('requires feedback when requesting a revision', async () => {
    expect(await qualityJourneyTriageReviewAction('revision', { ...input, feedback: undefined })).toMatchObject({
      success: false,
      status: 400,
    })
    expect(mocks.revision).not.toHaveBeenCalled()
  })

  it.each([{ actor: 'USER' }, { targetProjectId: 'forged' }, { feedbackScope: 'FULL_REPORT' }])(
    'rejects browser-supplied report authority',
    async injected => {
      expect(await qualityJourneyTriageReviewAction('revision', { ...input, ...injected })).toMatchObject({
        success: false,
      })
      expect(mocks.revision).not.toHaveBeenCalled()
    },
  )
})
