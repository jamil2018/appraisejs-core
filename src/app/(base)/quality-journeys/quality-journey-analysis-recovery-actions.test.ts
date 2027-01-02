import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  saved: vi.fn(),
  interrupted: vi.fn(),
  restart: vi.fn(),
  correction: vi.fn(),
  recover: vi.fn(),
  issue: vi.fn(),
  schedule: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/coordinator/app-managed-analysis-interruption', () => ({
  getAppManagedAnalysisInterruption: mocks.interrupted,
  issueAppManagedAnalysisInterruption: mocks.restart,
}))
vi.mock('@/services/coordinator/app-managed-analysis-correction', () => ({
  getAppManagedAnalysisCorrection: mocks.correction,
  issueAppManagedAnalysisCorrection: mocks.issue,
}))
vi.mock('@/services/coordinator/app-managed-analysis-retained-recovery', () => ({
  getAppManagedAnalysisRetainedRecovery: mocks.saved,
  recoverAppManagedAnalysisRetained: mocks.recover,
}))
vi.mock('@/services/coordinator/app-managed-progression-service', () => ({
  scheduleAppManagedJourneyContinuation: mocks.schedule,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
import { readJourneyAnalysisRecovery, resumeJourneyAnalysis } from './quality-journey-analysis-recovery-actions'
const hash = 'sha256:' + '1'.repeat(64)
const scope = { journeyId: 'journey', expectedStateHash: hash }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project' })
})
it('starts a distinct analysis request only after explicit recovery', async () => {
  const proof = { attemptId: 'old', failureHash: hash }
  const expectedStateHash = 'sha256:' + '2'.repeat(64)
  mocks.interrupted.mockResolvedValue(proof)
  mocks.restart.mockResolvedValue({ expectedStateHash })
  const recovery = await readJourneyAnalysisRecovery(scope)
  expect(recovery).toEqual({ kind: 'interrupted', ...proof })
  expect(mocks.restart).not.toHaveBeenCalled()
  await expect(resumeJourneyAnalysis({ ...scope, recovery })).resolves.toMatchObject({ success: true })
  expect(mocks.restart).toHaveBeenCalledWith({ ...scope, targetProjectId: 'project', ...proof })
  expect(mocks.issue).not.toHaveBeenCalled()
  expect(mocks.schedule).toHaveBeenCalledWith({ ...scope, targetProjectId: 'project', expectedStateHash })
})
it('recovers an existing proposal first and schedules no new worker', async () => {
  const retained = { attemptId: 'attempt', candidateHash: hash }
  mocks.saved.mockResolvedValue(retained)
  const recovery = await readJourneyAnalysisRecovery(scope)
  expect(recovery).toEqual({ kind: 'saved', ...retained })
  expect(mocks.correction).not.toHaveBeenCalled()
  expect(await resumeJourneyAnalysis({ ...scope, recovery })).toMatchObject({ success: true })
  expect(mocks.recover).toHaveBeenCalledWith({ ...scope, targetProjectId: 'project', ...retained })
  expect(mocks.schedule).not.toHaveBeenCalled()
})
it('wakes a replacement only after successful issuance', async () => {
  const failed = { attemptId: 'old', failureHash: hash }
  mocks.correction.mockResolvedValue(failed)
  const recovery = await readJourneyAnalysisRecovery(scope)
  mocks.issue.mockRejectedValueOnce(new Error('invalid assignment'))
  expect(await resumeJourneyAnalysis({ ...scope, recovery })).toMatchObject({ success: false })
  expect(mocks.schedule).not.toHaveBeenCalled()
  const successorHash = 'sha256:' + '2'.repeat(64)
  mocks.issue.mockResolvedValue({ expectedStateHash: successorHash })
  expect(await resumeJourneyAnalysis({ ...scope, recovery })).toMatchObject({ success: true })
  expect(mocks.issue).toHaveBeenCalledWith({ ...scope, targetProjectId: 'project', ...failed })
  expect(mocks.schedule).toHaveBeenCalledTimes(1)
  expect(mocks.schedule).toHaveBeenCalledWith({
    ...scope,
    expectedStateHash: successorHash,
    targetProjectId: 'project',
  })
})
it('rejects caller-supplied project identity', async () => {
  expect(
    await resumeJourneyAnalysis({
      ...scope,
      targetProjectId: 'other',
      recovery: { kind: 'replacement', attemptId: 'a', failureHash: hash },
    }),
  ).toMatchObject({ success: false })
  expect(mocks.project).not.toHaveBeenCalled()
})
it.each(['collision', 'environment'])(
  'binds the saved proposal digest to the %s correction and wakes only the new assignment',
  async kind => {
    const retained = { attemptId: 'old', failureHash: hash, reuseProposalHash: 'sha256:' + '3'.repeat(64) }
    mocks.correction.mockResolvedValue({ ...retained, environmentTrace: kind === 'environment' })
    const recovery = await readJourneyAnalysisRecovery(scope)
    expect(recovery).toEqual({ kind, ...retained })
    mocks.issue.mockResolvedValue({ expectedStateHash: hash })
    await expect(resumeJourneyAnalysis({ ...scope, recovery })).resolves.toMatchObject({ success: true })
    expect(mocks.issue).toHaveBeenCalledWith({ ...scope, targetProjectId: 'project', ...retained })
    expect(mocks.schedule).toHaveBeenCalledOnce()
    expect(mocks.recover).not.toHaveBeenCalled()
  },
)

it('requires an explicit browser recovery and schedules only the bound successor', async () => {
  const failed = { attemptId: 'old', failureHash: hash, browserRetry: true }
  mocks.correction.mockResolvedValue(failed)
  const recovery = await readJourneyAnalysisRecovery(scope)
  expect(recovery).toEqual({ kind: 'browser', attemptId: 'old', failureHash: hash })
  expect(mocks.schedule).not.toHaveBeenCalled()
  mocks.issue.mockResolvedValue({ expectedStateHash: hash })
  await expect(resumeJourneyAnalysis({ ...scope, recovery })).resolves.toMatchObject({ success: true })
  expect(mocks.issue).toHaveBeenCalledWith({ ...scope, targetProjectId: 'project', ...failed })
  expect(mocks.schedule).toHaveBeenCalledOnce()
})
