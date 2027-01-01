import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Environment, PrismaClient } from '@prisma/client'
import { freezeJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { nativeArtifactJson, sealNativeArtifact, type EngineNativePlan } from '@/lib/engine-native/artifact'
import { preparePlaywrightArtifact } from '@/lib/engine-native/playwright'
import { nativeJourneyAdmissionRefused, recordNativeJourneyPrelaunchRefusal } from './native-journey-admission-refusal'

function fixture() {
  const origin = 'http://127.0.0.1:43218'
  vi.stubEnv('APPRAISE_NATIVE_FIXTURE_ORIGIN', origin)
  const environment = {
    id: 'env',
    targetProjectId: 'project',
    name: 'Owned',
    baseUrl: origin,
    apiBaseUrl: null,
    expectedPageTitle: null,
    username: null,
    credentialState: 'NONE',
    passwordEnvironmentVariable: null,
    scopeVersion: 1,
  } as Environment
  const env = freezeJourneyExecutionEnvironment(environment, 'LOCAL_WORKSPACE')
  const plan: EngineNativePlan = {
    cases: [
      {
        caseId: 'case',
        scenarioRevisionId: 'revision',
        title: 'Owned',
        steps: [
          {
            stepId: 'open',
            operationId: 'browser.navigation.goto',
            version: '1',
            inputs: { url: '/' },
            action: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
          },
        ],
      },
    ],
  }
  const sealed = sealNativeArtifact({
    projectId: 'project',
    engine: 'playwright',
    plan,
    generated: preparePlaywrightArtifact(plan),
  })
  const binding = {
    id: 'binding',
    targetProjectId: 'project',
    journeyId: 'journey',
    preparedCapsuleId: 'prepared',
    preparedCapsuleHash: 'capsule-hash',
    artifactHash: sealed.artifactHash,
    environmentId: 'env',
    environmentHash: 'environment-hash',
    approvalHash: 'approval-hash',
    engine: 'playwright',
  }
  const frozen = [
    {
      preparedCapsuleId: binding.preparedCapsuleId,
      capsuleHash: binding.preparedCapsuleHash,
      testCaseId: 'case',
      scenarioRevisionId: 'revision',
      nativeTarget: 'playwright',
      retainedNativeSource: {
        bindingId: binding.id,
        artifactHash: binding.artifactHash,
        environmentHash: binding.environmentHash,
        approvalHash: binding.approvalHash,
      },
    },
  ]
  const cycle = {
    id: 'cycle',
    journeyId: 'journey',
    targetProjectId: 'project',
    environmentId: 'env',
    environmentSnapshotJson: env.json,
    environmentSnapshotHash: env.hash,
    preparedCapsulesJson: JSON.stringify(frozen),
    preparedCapsulesHash: hashRuntimeCapsuleValue(frozen),
  }
  const run = {
    id: 'test-run',
    runId: 'public-run',
    targetProjectId: 'project',
    intent: 'QUALITY_JOURNEY',
    environmentId: 'env',
    environment,
    environmentSnapshotJson: env.json,
    environmentSnapshotHash: env.hash,
    environmentSnapshotVersion: env.version,
    status: 'QUEUED',
    result: 'PENDING',
    runtimeCapsule: null as null | object,
    engineNativeQualification: null as null | object,
    testCases: [{ testCaseId: 'case', status: 'PENDING', result: 'UNTESTED' }],
  }
  const owner = {
    id: 'owner',
    runId: 'public-run',
    preparedCapsuleId: 'prepared',
    status: 'LAUNCHING',
    executionCycle: cycle,
    testRun: run,
  }
  const tx = {
    qualityJourneyExecutionTestRun: {
      findUnique: vi.fn(async () => owner),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    testRun: { updateMany: vi.fn(async () => ({ count: 1 })) },
    testRunTestCase: { updateMany: vi.fn(async () => ({ count: 1 })) },
    engineNativeJourneyBinding: { findUnique: vi.fn(async () => binding) },
    engineNativeArtifact: {
      findUnique: vi.fn(async () => ({
        artifactJson: nativeArtifactJson(sealed),
        planHash: sealed.artifact.planHash,
        executableHash: sealed.artifact.executableHash,
        engine: 'playwright',
      })),
    },
    engineNativeQualificationReceipt: { create: vi.fn<(_input: { data: Record<string, unknown> }) => Promise<object>>(async () => ({})) },
  }
  const client = { $transaction: async (body: (value: typeof tx) => unknown) => body(tx) } as unknown as PrismaClient
  return { client, tx, owner, run, cycle }
}
afterEach(() => vi.unstubAllEnvs())
describe('prelaunch refusal reconciliation (synthetic transaction contract)', () => {
  it('records an infrastructure block only for the exact unstarted native claim, not a browser result', async () => {
    const f = fixture()
    expect(await recordNativeJourneyPrelaunchRefusal(f.client, 'test-run', 'cycle')).toBe(true)
    expect(f.tx.testRun.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'test-run', status: 'QUEUED', result: 'PENDING' },
        data: expect.objectContaining({
          status: 'COMPLETED',
          result: 'BLOCKED',
          evidenceHealth: 'infrastructure_failure',
        }),
      }),
    )
    const evidence = f.tx.engineNativeQualificationReceipt.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>
    }
    expect(evidence.data).toMatchObject({
      status: 'ERROR',
      errorMessage: nativeJourneyAdmissionRefused,
      testRunId: 'test-run',
    })
    expect(evidence.data).not.toHaveProperty('receiptHash')
    expect(evidence.data).not.toHaveProperty('closureJson')
  })
  it('will not mark definite prelaunch refusal for prior receipts, changed ownership, or tampered scope', async () => {
    for (const change of [
      (f: ReturnType<typeof fixture>) => {
        f.run.engineNativeQualification = {}
      },
      (f: ReturnType<typeof fixture>) => {
        f.run.runtimeCapsule = {}
      },
      (f: ReturnType<typeof fixture>) => {
        f.owner.status = 'RUNNING'
      },
      (f: ReturnType<typeof fixture>) => {
        f.cycle.preparedCapsulesHash = 'foreign'
      },
    ]) {
      const f = fixture()
      change(f)
      expect(await recordNativeJourneyPrelaunchRefusal(f.client, 'test-run', 'cycle')).toBe(false)
      expect(f.tx.testRun.updateMany).not.toHaveBeenCalled()
      expect(f.tx.engineNativeQualificationReceipt.create).not.toHaveBeenCalled()
    }
  })
})
