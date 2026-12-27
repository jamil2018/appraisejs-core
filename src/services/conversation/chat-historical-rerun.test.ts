import type { PrismaClient } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answerChatRerun,
  answerRerunOutcome,
  readChatRerunReview,
  startChatRerun,
  verifySavedChatRerun,
} from './chat-historical-rerun'

const f = vi.hoisted(() => ({
  steps: vi.fn(),
  approval: vi.fn(),
  review: vi.fn(),
  successor: vi.fn(),
  waiting: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
  source: vi.fn(),
  message: vi.fn(),
}))
vi.mock('./run-failure-explanation', () => ({ listRunFailedSteps: f.steps }))
vi.mock('@/services/report/journey-assertion-lineage', () => ({ readReportJourneyAssertion: f.approval }))
vi.mock('@/services/test-run/historical-rerun-service', () => ({
  readHistoricalRerun: f.review,
  readHistoricalRerunSuccessor: f.successor,
  readJourneyAwaitingRetry: f.waiting,
  startReviewedRerun: f.start,
}))
vi.mock('./run-status-request', () => ({ answerRunStatus: f.status }))
const client = {
  testRun: { findFirst: f.source },
  projectConversationMessage: { findFirst: f.message },
} as unknown as PrismaClient
const binding = { reviewHash: `sha256:${'a'.repeat(64)}`, reportId: 'report', reportStepId: 'step' }
const step = {
  id: 'step',
  name: 'Shows order number',
  order: 1,
  reportScenario: { name: 'Checkout', reportFeature: { reportId: 'report' } },
}
const scope = { targetProjectId: 'project', testRunId: 'original' }
const approval = {
  testRunId: 'original',
  scenarioRevisionId: 'rev-1',
  attemptId: 'attempt',
  approvalId: 'approval',
  evidenceReceiptId: 'receipt',
  receiptHash: 'receipt-hash',
}
const review = {
  ...approval,
  status: 'ready',
  portfolioRevision: 1,
  reviewHash: binding.reviewHash,
  scenarioTitle: 'Checkout',
  receiptId: approval.evidenceReceiptId,
}

beforeEach(() => {
  vi.resetAllMocks()
  f.steps.mockResolvedValue([step])
  f.review.mockResolvedValue(review)
  f.approval.mockResolvedValue(approval)
})

describe('saved chat rerun review', () => {
  it('binds the exact selected step, revision, original attempt and native authority hash', async () => {
    const answer = await answerChatRerun('project', 'original', { reportId: 'report', reportStepId: 'step' }, client)
    expect(answer.records).toEqual([
      { kind: 'TEST_RUN', id: 'original', title: 'Review approved check · Checkout', historicalRerun: binding },
    ])
    expect(f.approval.mock.calls[0][0]).toEqual({
      targetProjectId: 'project',
      reportId: 'report',
      reportStepId: 'step',
    })
  })
  it('persists the failed member and rejects a sibling submitted against the saved review', async () => {
    f.approval.mockResolvedValue({ ...approval, grouped: true })
    const answer = await answerChatRerun('project', 'original', undefined, client)
    const selected = { ...binding, scenarioRevisionId: 'rev-1' }
    expect(answer.records[0]?.historicalRerun).toEqual(selected)
    expect(f.review.mock.calls[0][0]).toEqual({ ...scope, scenarioRevisionId: 'rev-1' })
    f.message.mockResolvedValue({ recordsJson: JSON.stringify(answer.records) })
    const request = {
      ...scope,
      scenarioRevisionId: 'rev-1',
      reviewHash: binding.reviewHash,
      conversationId: 'chat',
      messageId: 'offer',
    }
    await expect(verifySavedChatRerun(request, client)).resolves.toBeUndefined()
    await expect(verifySavedChatRerun({ ...request, scenarioRevisionId: 'rev-2' }, client)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    f.review.mockResolvedValue({ ...review, scenarioRevisionId: 'rev-2' })
    expect(await readChatRerunReview('project', 'original', selected, client)).toBeNull()
  })
  it('returns bounded step choices before reading authority for a run with multiple failed checks', async () => {
    f.steps.mockResolvedValue([step, { ...step, id: 'step2' }])
    const answer = await answerChatRerun('project', 'original', undefined, client)
    expect(answer.records.map(r => r.reportStepId)).toEqual(['step', 'step2'])
    expect(f.review).not.toHaveBeenCalled()
    expect(f.approval).not.toHaveBeenCalled()
  })
  it.each([
    { attemptId: 'other' },
    { testRunId: 'other' },
    { approvalId: 'other' },
    { scenarioRevisionId: 'rev-2' },
    { receiptHash: 'other' },
  ])('refuses a mismatched selected failure %o', async mismatch => {
    f.approval.mockResolvedValue({ ...approval, ...mismatch })
    expect((await answerChatRerun('project', 'original', undefined, client)).records).toEqual([])
    expect(await readChatRerunReview('project', 'original', binding, client)).toBeNull()
  })
  it('requires the persisted message, project, original run and unchanged hash again before a decision', async () => {
    const saved = { kind: 'TEST_RUN', id: 'original', historicalRerun: binding }
    f.message.mockResolvedValue({ recordsJson: JSON.stringify([saved]) })
    const request = { ...scope, reviewHash: binding.reviewHash, conversationId: 'chat', messageId: 'offer' }
    await expect(verifySavedChatRerun(request, client)).resolves.toBeUndefined()
    expect(f.message.mock.calls[0][0].where).toEqual({
      id: 'offer',
      conversationId: 'chat',
      role: 'APPRAISE',
      conversation: { targetProjectId: 'project' },
    })
    f.review.mockResolvedValue({ ...review, reviewHash: 'changed' })
    await expect(verifySavedChatRerun(request, client)).rejects.toMatchObject({ code: 'CONFLICT' })
    f.review.mockResolvedValue(review)
    f.message.mockResolvedValue({ recordsJson: JSON.stringify([{ ...saved, id: 'other' }]) })
    await expect(verifySavedChatRerun(request, client)).rejects.toMatchObject({ code: 'CONFLICT' })
  })
  it('starts nothing when the check, approval or target changed after the review was shown', async () => {
    f.message.mockResolvedValue({
      recordsJson: JSON.stringify([{ kind: 'TEST_RUN', id: 'original', historicalRerun: binding }]),
    })
    const request = { ...scope, reviewHash: binding.reviewHash, conversationId: 'chat', messageId: 'offer' }
    f.review.mockResolvedValue({ ...review, reviewHash: 'changed' })
    await expect(startChatRerun(request, client)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(f.start).not.toHaveBeenCalled()
    f.review.mockResolvedValue(review)
    f.start.mockResolvedValue({ status: 'started', successorRunId: 'successor' })
    await expect(startChatRerun(request, client)).resolves.toMatchObject({ successorRunId: 'successor' })
    expect(f.start.mock.calls).toEqual([[{ ...scope, reviewHash: binding.reviewHash }, client]])
  })
  it('reads successor outcome through the scoped successor run and links original failure separately', async () => {
    f.successor.mockResolvedValue({ status: 'started', successorRunId: 'successor' })
    f.source.mockResolvedValue({ id: 'original', name: 'Checkout', result: 'FAILED' })
    f.status.mockResolvedValue({
      content: 'Recorded result: passed. Report evidence is valid.',
      records: [
        { kind: 'TEST_RUN', id: 'successor', title: 'Run' },
        { kind: 'REPORT', id: 'new-report', title: 'Open report' },
      ],
    })
    const answer = await answerRerunOutcome('project', 'original', client)
    expect(f.status.mock.calls[0].slice(0, 3)).toEqual(['project', '', { kind: 'TEST_RUN', id: 'successor' }])
    expect(answer.content).toContain('Original run original recorded failed. Successor rerun successor.')
    expect(answer.records.map(r => [r.id, r.rerunRole])).toEqual([
      ['original', 'source'],
      ['successor', 'successor'],
      ['new-report', undefined],
    ])
    f.waiting.mockResolvedValue('journey')
    const waiting = await answerRerunOutcome('project', 'original', client)
    expect(waiting.content).toContain('Allow discovery and run retry')
    expect(waiting.records[0]).toMatchObject({ kind: 'QUALITY_JOURNEY', id: 'journey' })
    f.successor.mockResolvedValue(null)
    const pending = await answerRerunOutcome('project', 'original', client)
    expect(pending.records).toEqual([answer.records[0]])
    expect(pending.content).toContain('no recorded successor')
    f.source.mockResolvedValue(null)
    expect((await answerRerunOutcome('project', 'original', client)).records).toEqual([])
  })
})
