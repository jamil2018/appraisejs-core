import type { Prisma } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { previewPlaywrightProjectInTransaction } from './playwright-project-export'

vi.mock('./prepared-native-export', () => ({
  preparedExportJourneyStates: [],
  preparationCycleId: async () => 'current',
  readApprovedPreparedNativeSource: async () => ({
    identity: { testCaseId: 'approved', scenarioContentHash: 'hash' },
    selection: [
      {
        suite: { id: 'suite' },
        testCase: {
          title: 'Explore',
          description: 'Test',
          steps: [{ order: 1, label: 'Go', gherkinStep: 'Given Explore', invocation: { inputs: {} } }],
        },
      },
    ],
  }),
}))
vi.mock('@/lib/runtime-capsule/journey-export-plan', () => ({
  compileReviewedPortablePlaywright: (_source: unknown, reference?: string) => ({
    runtimeCollection:
      reference && reference !== '/unsupported' ? { kind: 'inventory', reference, route: '/explore' } : undefined,
    steps: [],
    reviewSteps: [{ firstLine: 1 }],
    approvedStepIds: ['step'],
    source: 'test',
    planHash: 'plan',
    sourceHash: 'source',
  }),
}))
function fixture(
  { cycleId = 'previous', scenarioRevisionId = 'rev', label = 'Go', stage = 'ANALYSIS' } = {},
  repositoryTestData?: unknown,
) {
  const live = {
    title: 'Explore',
    description: 'Test',
    steps: [{ order: 1, label, gherkinStep: 'Given Explore', invocationJson: '{"inputs":{}}' }],
    flowBlocks: [],
    TestSuite: [{ id: 'suite' }],
  }
  const tx = {
    targetProject: { findUnique: async () => ({ id: 'p' }) },
    qualityJourney: {
      findMany: async () => [
        { id: 'draft', stage, revisions: [], activeScenarioPortfolioRevision: null },
        {
          id: 'journey',
          revisions: [],
          activeCycleId: 'current',
          activeScenarioPortfolioRevision: {
            targetProjectId: 'p',
            journeyId: 'journey',
            scenarios: [
              {
                scenarioRevisionId: 'rev',
                stableScenarioId: 'stable',
                behavioralIntentJson: JSON.stringify({ repositoryTestData }),
              },
            ],
          },
        },
      ],
    },
    qualityJourneyPreparedRuntimeCapsule: { findMany: async () => [{ id: 'capsule', capsuleHash: 'hash' }] },
    testCase: {
      findMany: async () => [
        { ...live, id: 'approved' },
        { ...live, id: 'older' },
      ],
    },
    qualityJourneyAutomationTargetBinding: {
      findMany: async () => [
        {
          testCaseId: 'older',
          journeyId: 'journey',
          materializationAssociations: [{ materialization: { cycleId, scenarioRevisionId } }],
        },
      ],
    },
    environment: { findMany: async () => [] },
  }
  return tx as unknown as Prisma.TransactionClient
}
it('lists drafts and previous preparations separately from the current approved runnable scenario', async () => {
  const result = await previewPlaywrightProjectInTransaction('p', fixture(), 'repository')
  expect(result.scenarios.map(s => s.testCaseId)).toEqual(['approved'])
  expect(result.leftOut.map(s => s.scenarioId)).toEqual(['draft', 'older'])
  await expect(previewPlaywrightProjectInTransaction('p', fixture())).rejects.toMatchObject({ code: 'CONFLICT' })
})
it.each([{ cycleId: 'current' }, { scenarioRevisionId: 'different' }, { label: 'changed' }, { stage: 'AUTOMATION' }])(
  'blocks unverified or changed cases %o',
  async change => {
    await expect(previewPlaywrightProjectInTransaction('p', fixture(change), 'repository')).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  },
)

it.each([
  [undefined, 'rev', 'approved', '/old'],
  [undefined, 'another', 'approved', undefined],
  [undefined, 'rev', 'different', undefined],
  [{ mode: 'fixed' }, 'rev', 'approved', undefined],
  [{ mode: 'live', referencePath: '/archive' }, 'rev', 'approved', '/archive'],
] as const)(
  'honors the approved data source %o with previous revision %s and case %s',
  async (policy, revision, id, expected) => {
    const result = await previewPlaywrightProjectInTransaction('p', fixture({}, policy), 'repository', {
      [JSON.stringify([revision, id])]: '/old',
    })
    const manifest = JSON.parse(result.files.get('appraise-playwright/appraise-project.json')!)
    expect(manifest.scenarios[0].runtimeCollection?.reference).toBe(expected)
  },
)
it.each(['/unsupported', '//outside', 'https://outside', '/list?token=1', '/../other', '/#list', ''])(
  'never silently substitutes fixed values for invalid live checks %s',
  async referencePath => {
    await expect(
      previewPlaywrightProjectInTransaction('p', fixture({}, { mode: 'live', referencePath }), 'repository'),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  },
)
