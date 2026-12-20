import type { PrismaClient } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey'
import { readReleaseReview } from './release-review'

const approval = {
  journeyId: 'journey',
  cycleId: 'cycle',
  sourceCycleId: 'execution',
  receiptId: 'receipt',
  receiptHash: hash('receipt'),
  scenarioRevisionId: 'scenario-r1',
  approvalId: 'decision-1',
  result: 'FAILED',
  testCaseId: 'case-1',
}
const scope = { journeyId: 'journey', targetProjectId: 'project', testRunId: 'run-1' }
const mocks = vi.hoisted(() => ({ passing: vi.fn(), standard: vi.fn() }))
vi.mock('@/services/report/journey-assertion-lineage', () => ({
  readHistoricalPassingReleaseApproval: mocks.passing,
  readHistoricalRunApproval: mocks.standard,
  readReportJourneyAssertion: () => ({ ...approval, testRunId: scope.testRunId, step: { expected: 'Order number 1' } }),
}))

beforeEach(() => {
  mocks.passing.mockReset().mockResolvedValue(null)
  mocks.standard
    .mockReset()
    .mockImplementation((request: { scenarioRevisionId?: string; requiredResult?: string }) =>
      request.scenarioRevisionId === 'scenario-r2' && !request.requiredResult
        ? { ...approval, scenarioRevisionId: 'scenario-r2', result: 'PASSED', testCaseId: 'case-2' }
        : approval,
    )
})

function closureRow() {
  const source = {
    ...scope,
    cycleId: 'cycle',
    executionCycleId: 'execution',
    runs: [
      {
        testRunId: 'run-1',
        evidenceReceiptId: 'receipt',
        receiptHash: approval.receiptHash,
        scenarioRevisionId: 'scenario-r1',
      },
    ],
  }
  const report = {
    schemaVersion: 'appraise.quality-journey/v1',
    reportRevisionId: 'triage-r1',
    cycleId: 'cycle',
    executionCycleId: 'execution',
    inputHash: hash(source),
    summary: 'Recorded failure',
    findings: [],
    coverage: [
      {
        requirementId: 'requirement-1',
        scenarioRevisionIds: ['scenario-r1'],
        testRunIds: ['run-1'],
        outcome: 'FAILED',
        rationale: 'Missing order number',
      },
    ],
    residualRisks: ['Order number missing'],
    recommendations: ['Check the order page'],
  }
  const reportHash = hash({ report, source })
  const reportRevision = {
    kind: 'TEST_REPORT_ANALYSIS_REVISION',
    artifactId: 'triage-r1',
    revisionId: 'triage-r1',
    contentHash: reportHash,
  }
  const closure = {
    schemaVersion: 'appraise.quality-journey/v1',
    closureId: 'closure',
    journeyId: 'journey',
    cycleId: 'cycle',
    reportRevision,
    decision: 'RISK_ACCEPTED',
    actorId: 'USER',
    unresolvedItems: [{ itemId: 'risk-1', summary: 'Missing order number', artifactRefs: [reportRevision] }],
    riskAcceptance: {
      rationale: 'Accepted in this local trial.',
      acceptedItemIds: ['risk-1'],
      acceptedAt: '2025-01-01T00:00:00.000Z',
    },
    closedAt: '2025-01-01T00:00:00.000Z',
  }
  return {
    id: 'closure',
    reportRevisionId: 'triage-r1',
    closureJson: JSON.stringify(closure),
    contentHash: hash(closure),
    reportHash,
    requestHash: hash('request'),
    report: {
      contentHash: reportHash,
      reportJson: JSON.stringify(report),
      assignment: { inputHash: report.inputHash, inputJson: JSON.stringify(source) },
      review: { journeyId: 'journey', kind: 'RISK_ACCEPTED', requestHash: hash('request') },
    },
  }
}

it('reports recorded risk separately from the failed check and refuses a tampered acceptance', async () => {
  const row = closureRow()
  const client = {
    qualityJourneyExecutionTestRun: {
      findFirst: async () => ({
        executionCycleId: 'execution',
        testRun: { status: 'COMPLETED', result: 'FAILED', reports: [{ id: 'report' }] },
      }),
    },
    qualityJourneyClosure: { findFirst: async () => row },
    reportStep: { findMany: async () => [{ id: 'step' }] },
  } as unknown as PrismaClient
  expect(await readReleaseReview(scope, client)).toMatchObject({
    status: 'verified',
    result: 'FAILED',
    risk: {
      status: 'accepted',
      rationale: 'Accepted in this local trial.',
      items: [{ id: 'risk-1', summary: 'Missing order number' }],
    },
  })
  row.report.review.kind = 'CLOSED'
  expect(await readReleaseReview(scope, client)).toMatchObject({
    status: 'verified',
    result: 'FAILED',
    risk: { status: 'unavailable' },
  })
  row.report.review.kind = 'RISK_ACCEPTED'
  row.report.assignment.inputJson = row.report.assignment.inputJson.replace('scenario-r1', 'scenario-r2')
  expect(await readReleaseReview(scope, client)).toMatchObject({
    status: 'verified',
    result: 'FAILED',
    risk: { status: 'unavailable' },
  })
})

it('keeps the passing scenario separate from failures in the same run', async () => {
  const client = {
    qualityJourneyExecutionTestRun: {
      findFirst: async () => ({
        executionCycleId: 'execution',
        testRun: { status: 'COMPLETED', result: 'FAILED', reports: [{ id: 'report' }] },
      }),
    },
    qualityJourneyClosure: { findFirst: async () => null },
  } as unknown as PrismaClient
  await expect(readReleaseReview({ ...scope, scenarioRevisionId: 'scenario-r2' }, client)).resolves.toMatchObject({
    status: 'verified',
    result: 'PASSED',
    approval: { scenarioRevisionId: 'scenario-r2' },
    failedStep: undefined,
  })
  expect(mocks.passing).not.toHaveBeenCalled()
})

it('uses grouped passing lineage only after the original passing reader cannot verify it', async () => {
  mocks.standard.mockResolvedValue(null)
  mocks.passing.mockResolvedValue({ ...approval, result: 'PASSED' })
  const client = {
    qualityJourneyExecutionTestRun: {
      findFirst: async () => ({
        executionCycleId: 'execution',
        testRun: { status: 'COMPLETED', result: 'PASSED', reports: [{ id: 'report' }] },
      }),
    },
    qualityJourneyClosure: { findFirst: async () => null },
  } as unknown as PrismaClient

  await expect(readReleaseReview(scope, client)).resolves.toMatchObject({
    status: 'verified',
    result: 'PASSED',
    risk: { status: 'none' },
  })
  expect(mocks.standard).toHaveBeenCalledWith(expect.objectContaining({ requiredResult: 'PASSED' }), client)
  expect(mocks.passing).toHaveBeenCalledOnce()
})

it('keeps a failed aggregate unavailable when only a passing scenario can be verified', async () => {
  mocks.standard.mockResolvedValue(null)
  mocks.passing.mockResolvedValue({ ...approval, result: 'PASSED' })
  const client = {
    qualityJourneyExecutionTestRun: {
      findFirst: async () => ({
        executionCycleId: 'execution',
        testRun: { status: 'COMPLETED', result: 'FAILED', reports: [{ id: 'report' }] },
      }),
    },
  } as unknown as PrismaClient

  await expect(readReleaseReview(scope, client)).resolves.toEqual({ status: 'unavailable' })
  expect(mocks.standard).toHaveBeenCalledWith(expect.objectContaining({ requiredResult: 'FAILED' }), client)
  expect(mocks.passing).not.toHaveBeenCalled()
})
