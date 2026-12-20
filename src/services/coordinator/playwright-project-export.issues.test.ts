import { expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('./prepared-native-export', () => ({
  preparedExportJourneyStates: [{ status: 'CLOSED' }],
  readApprovedPreparedNativeSource: mocks.read,
}))
vi.mock('@/lib/quality-journey/project-automation-framework', () => ({ requireCompatibleProjectAutomation: vi.fn() }))
import { previewPlaywrightProjectInTransaction } from './playwright-project-export'

function fixture(overrides: Record<string, unknown> = {}) {
  const materialization = {
    status: 'MATERIALIZED',
    targetProjectId: 'project',
    journeyId: 'journey',
    cycleId: 'cycle',
    scenarioRevisionId: 'revision',
    portfolioRecordId: 'portfolio',
    testCaseId: 'case',
    ...overrides,
  }
  const tx = {
    targetProject: { findUnique: vi.fn().mockResolvedValue({ id: 'project', automationFramework: 'PLAYWRIGHT' }) },
    qualityJourney: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'journey',
          activeCycleId: 'cycle',
          revisions: [],
          activeScenarioPortfolioRevision: {
            id: 'portfolio',
            targetProjectId: 'project',
            journeyId: 'journey',
            scenarios: [{ scenarioRevisionId: 'revision', behavioralIntentJson: '{"title":"About"}' }],
          },
        },
      ]),
    },
    testCase: {
      findMany: vi.fn().mockResolvedValue([
        { id: 'case', title: 'About', steps: [], flowBlocks: [], TestSuite: [] },
        { id: 'independent', title: 'Independent', steps: [], flowBlocks: [], TestSuite: [] },
      ]),
    },
    qualityJourneyPreparedRuntimeCapsule: {
      findMany: vi.fn().mockResolvedValue([{ id: 'capsule', capsuleHash: 'hash', materialization }]),
    },
  }
  return tx as unknown as Prisma.TransactionClient
}

it('keeps the specific native refusal and one independent unprepared issue', async () => {
  mocks.read.mockRejectedValueOnce(
    new ServiceError('This operation has not qualified for managed native execution.', 'CONFLICT', 409, {
      protocol: 'PREPARED_NATIVE_COMPATIBILITY_V1',
      reason: 'UNQUALIFIED_OPERATION',
    }),
  )
  await expect(previewPlaywrightProjectInTransaction('project', fixture())).rejects.toMatchObject({
    details: {
      issues: [
        { scenarioId: 'revision', reason: 'This operation has not qualified for managed native execution.' },
        { scenarioId: 'independent', reason: expect.stringContaining('verified Test preparation') },
      ],
    },
  })
})

it('keeps the unprepared warning when the materialization identity or refusal differs', async () => {
  for (const [overrides, reason] of [
    [{ testCaseId: 'other' }, 'This operation has not qualified for managed native execution.'],
    [{ status: 'FAILED' }, 'This operation has not qualified for managed native execution.'],
    [{ cycleId: 'old' }, 'This operation has not qualified for managed native execution.'],
    [{ portfolioRecordId: 'old' }, 'This operation has not qualified for managed native execution.'],
    [{}, 'The prepared manifest has changed.'],
  ] as const) {
    mocks.read.mockRejectedValueOnce(
      new ServiceError(
        reason,
        'CONFLICT',
        409,
        reason.startsWith('This operation')
          ? { protocol: 'PREPARED_NATIVE_COMPATIBILITY_V1', reason: 'UNQUALIFIED_OPERATION' }
          : undefined,
      ),
    )
    await expect(previewPlaywrightProjectInTransaction('project', fixture(overrides))).rejects.toMatchObject({
      details: {
        issues: expect.arrayContaining([
          expect.objectContaining({ scenarioId: 'case', reason: expect.stringContaining('verified Test preparation') }),
        ]),
      },
    })
  }
  mocks.read.mockRejectedValueOnce(
    new ServiceError('This operation has not qualified for managed native execution.', 'CONFLICT', 409),
  )
  await expect(previewPlaywrightProjectInTransaction('project', fixture())).rejects.toMatchObject({
    details: {
      issues: expect.arrayContaining([
        expect.objectContaining({ scenarioId: 'case', reason: expect.stringContaining('verified Test preparation') }),
      ]),
    },
  })
})
