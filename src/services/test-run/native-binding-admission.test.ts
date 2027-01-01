import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeCapsuleMaterializer } from '@/lib/runtime-capsule/materializer'
import { nativeAdvancedActionDefinitions } from '@/lib/engine-native/native-action-catalog'
import { builtInStepDefinitions, computeStepReferenceHash } from '../../../packages/cucumber-runtime/src/step-definitions'
import { createIndependentAuthoredCapsuleTestRun } from './test-run-service'

const db = vi.hoisted(() => ({
  environment: { findFirst: vi.fn() },
  targetProject: { findUnique: vi.fn() },
  testCase: { findMany: vi.fn() },
  testRun: { findUniqueOrThrow: vi.fn() },
  stepDefinition: { findMany: vi.fn() },
  $transaction: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({ default: db }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

const targetProjectId = 'owned'
const input = {
  name: 'Saved test',
  environmentId: 'env',
  targetProjectId,
  selections: [{ testCaseId: 'case', testSuiteId: 'suite' }],
}

function arrange(definition: (typeof builtInStepDefinitions)[number], bindings: Record<string, string>) {
  vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '0')
  const environment = { id: input.environmentId }
  const targetProject = { automationFramework: 'PLAYWRIGHT', kind: 'LOCAL' }
  const testSuite = { id: 'suite', targetProjectId }
  const { id, version } = definition.identity
  const step = { id, version, definitionHash: computeStepReferenceHash(definition) }
  const testCase = {
    id: 'case',
    targetProjectId,
    TestSuite: [testSuite],
    steps: [{ invocationJson: JSON.stringify({ step, inputs: {} }) }],
    ...bindings,
  }
  db.environment.findFirst.mockResolvedValue(environment)
  db.targetProject.findUnique.mockResolvedValue(targetProject)
  db.testCase.findMany.mockResolvedValue([testCase])
  db.stepDefinition.findMany.mockResolvedValue([{ id, version, definitionJson: JSON.stringify(definition) }])
  db.testRun.findUniqueOrThrow.mockResolvedValue({
    targetProjectId,
    targetProject,
    environment,
    intent: 'INDEPENDENT',
    testCases: [{ testSuite, testCase }],
  })
}

it.each(['nativeFlowJson', 'nativeSessionResourceJson', 'nativeApiClientResourceJson'])(
  'refuses to flatten %s both at legacy admission and when materializing an already queued run',
  async key => {
    arrange(builtInStepDefinitions[0], { [key]: '{}' })
    await expect(createIndependentAuthoredCapsuleTestRun(input)).rejects.toThrow(/native source/)
    expect(db.$transaction).not.toHaveBeenCalled()
    const materializer = new RuntimeCapsuleMaterializer(db as never, process.cwd())
    await expect(materializer.materializeAuthored({ testRunId: 'queued' })).rejects.toThrow(/native source/)
    expect(db.stepDefinition.findMany).not.toHaveBeenCalled()
  },
)
it('refuses a flat native-only Action before reserving a legacy run', async () => {
  arrange(nativeAdvancedActionDefinitions[0], {})
  await expect(createIndependentAuthoredCapsuleTestRun(input)).rejects.toThrow(/native source/)
  expect(db.$transaction).not.toHaveBeenCalled()
})
