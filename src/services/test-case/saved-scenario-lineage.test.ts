import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'
import { readSavedScenarioLineage } from './saved-scenario-lineage'

const fakes = vi.hoisted(() => ({
  materialization: vi.fn(),
  run: vi.fn(),
  mappings: vi.fn(),
  approved: vi.fn(),
  verifiedTarget: vi.fn(),
  live: vi.fn(),
  readSource: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({
  default: {
    $transaction: (operation: (tx: object) => unknown) =>
      operation({
        qualityJourneyAutomationMaterialization: { findFirst: fakes.materialization },
        qualityJourneyExecutionTestRun: { findFirst: fakes.run },
      }),
  },
}))
vi.mock('@/services/coordinator/prepared-approved-intent', () => ({
  preparedIntentRelations: {},
  verifiedMappings: fakes.mappings,
}))
vi.mock('@/services/coordinator/journey-suite-custody', () => ({
  verifiedTargetPacket: fakes.verifiedTarget,
  currentReviewedGroup: fakes.live,
}))
vi.mock('@/services/coordinator/prepared-scenario-approval', () => ({ verifiedApprovalChain: fakes.approved }))
vi.mock('@/services/test-run/test-run-artifact-access-service', () => ({
  TestRunArtifactAccessService: class {
    readNativeSource = fakes.readSource
  },
}))

const steps = [0, 1, 2].map(order => ({
  order,
  gherkinStep: 'Go',
  label: 'Action',
  icon: 'VALIDATION',
  invocationJson: String(order),
}))
const testCase = { id: 'case', title: 'Title', description: 'Description', steps }
const saved = { ...testCase, steps: [...steps].reverse(), testSuiteIds: ['suite'] }
const approvedSteps = ['open', 'pay', 'pay']
const source = {
  scenarioRevisionId: 'rev',
  scenarioContentHash: 'digest',
  sourceHash: 'hash',
  target: 'playwright',
  steps: approvedSteps.map(approvedStepId => ({ approvedStepId })),
  source: 'source bytes',
}

describe('saved scenario provenance', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fakes.materialization.mockResolvedValue({
      journeyId: 'journey',
      decisionId: 'decision',
      scenarioRevisionId: 'rev',
      scenarioContentHash: 'digest',
      preparedCapsule: { id: 'capsule' },
      targetBindingAssociations: [{ targetBinding: {} }],
    })
    fakes.run.mockResolvedValue({ testRunId: 'row', runId: 'run' })
    fakes.verifiedTarget.mockReturnValue({ testCase, suite: { id: 'suite', membership: {} } })
    fakes.live.mockResolvedValue(true)
    fakes.approved.mockResolvedValue(true)
    fakes.mappings.mockReturnValue(approvedSteps.map(sourceScenarioStepId => ({ sourceScenarioStepId })))
    fakes.readSource.mockResolvedValue(source)
  })

  it('checks approval, exact saved order, capsule, project and native receipt before linking retained code', async () => {
    expect(await readSavedScenarioLineage('shop', saved)).toEqual({
      revisionId: 'rev',
      approvedSteps,
      source: { testRunId: 'row', hash: 'hash', target: 'playwright' },
    })
    expect(fakes.materialization).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ targetProjectId: 'shop', testCaseId: 'case' }) }),
    )
    expect(fakes.approved).toHaveBeenCalledWith(
      expect.anything(),
      { targetProjectId: 'shop', journeyId: 'journey' },
      'decision',
    )
    expect(fakes.run).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          preparedCapsuleId: 'capsule',
          executionCycle: { targetProjectId: 'shop', journeyId: 'journey' },
        }),
      }),
    )
    expect(fakes.readSource).toHaveBeenCalledWith({
      expectedTargetProjectId: 'shop',
      expectedTestRunId: 'row',
      runId: 'run',
    })
  })
  it('omits unproven, stale, or changed group lineage without attempting artifact access', async () => {
    fakes.approved.mockResolvedValueOnce(false)
    expect(await readSavedScenarioLineage('shop', saved)).toBeNull()
    fakes.live.mockResolvedValueOnce(false)
    expect(await readSavedScenarioLineage('shop', saved)).toBeNull()
    expect(await readSavedScenarioLineage('shop', { ...saved, steps: steps.slice(1) })).toBeNull()
    expect(fakes.readSource).not.toHaveBeenCalled()
  })
  it('preserves legacy singleton mappings without attributing unrelated or unverifiable code', async () => {
    fakes.verifiedTarget.mockReturnValue({ testCase, suite: { id: 'suite' } })
    fakes.readSource.mockResolvedValueOnce({ ...source, scenarioContentHash: 'foreign' })
    fakes.readSource.mockResolvedValueOnce({ ...source, steps: [...source.steps].reverse() })
    fakes.readSource.mockRejectedValueOnce(new ServiceError('unavailable', 'CONFLICT', 409))
    for (let i = 0; i < 3; i++)
      expect(await readSavedScenarioLineage('shop', saved)).toEqual({ revisionId: 'rev', approvedSteps, source: null })
    expect(fakes.live).not.toHaveBeenCalled()
  })
})
