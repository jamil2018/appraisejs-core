import { describe, expect, it, vi } from 'vitest'
import type { EngineNativeQualificationReceipt, PrismaClient } from '@prisma/client'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { qualityJourneyExecutionConsentScopeSchema } from '@/lib/quality-journey/execution-contracts'
import { nativeArtifactJson, sealNativeArtifact, type EngineNativePlan } from '@/lib/engine-native/artifact'
import { preparePlaywrightArtifact } from '@/lib/engine-native/playwright'
import {
  assertNativePermissionConsumption,
  nativePermissionScope,
  nativeRequestScopeHash,
} from './native-run-permission-service'

const id = '2f259775-71ad-4aa9-831e-849a62595230'
const digest = (char: string) => 'sha256:' + char.repeat(64)
const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'case',
      scenarioRevisionId: 'rev',
      title: 'Owned mutation',
      steps: [
        {
          stepId: 'open',
          operationId: 'browser.navigation.goto',
          version: '1',
          inputs: { url: '/' },
          action: { id: 'browser.navigation.goto', version: '1', definitionHash: digest('a') },
        },
        {
          stepId: 'click',
          operationId: 'browser.mouse.click',
          version: '1',
          inputs: { target: '#owned' },
          action: { id: 'browser.mouse.click', version: '1', definitionHash: digest('b') },
        },
      ],
    },
  ],
  changesData: true,
}
function build() {
  const artifact = sealNativeArtifact({
    projectId: 'project',
    engine: 'playwright',
    plan,
    generated: preparePlaywrightArtifact(plan),
  })
  const receipt = {
    id: 'receipt',
    targetProjectId: 'project',
    testRunId: 'run',
    journeyExecutionCycleId: 'cycle',
    caseId: 'case',
    artifactHash: artifact.artifactHash,
    environmentId: 'env',
    fixtureOrigin: 'http://127.0.0.1:43218',
    engine: 'playwright',
    policyScope: nativePermissionScope,
  } as EngineNativeQualificationReceipt
  const request = {
    requestId: id,
    caseId: 'case',
    stepId: 'click',
    origin: receipt.fixtureOrigin,
    method: 'POST' as const,
    path: '/checkout?item=pen',
    expiresAt: '2027-01-01T00:00:15.000Z',
  }
  const scopeHash = nativeRequestScopeHash(receipt, request)
  const decision = {
    requestId: id,
    qualificationReceiptId: receipt.id,
    targetProjectId: 'project',
    testRunId: 'run',
    caseId: 'case',
    stepId: 'click',
    origin: request.origin,
    method: request.method,
    path: request.path,
    scopeHash,
    status: 'ALLOWED',
    decisionSource: 'UI',
    expiresAt: new Date(request.expiresAt),
    decidedAt: new Date('2027-01-01T00:00:05.000Z'),
    decisionHash: hashRuntimeCapsuleValue({
      scopeHash,
      resolution: 'ALLOWED',
      decisionSource: 'UI',
      decidedAt: '2027-01-01T00:00:05.000Z',
    }),
  }
  const client = {
    engineNativeRunPermission: { findMany: vi.fn(async () => [decision]) },
    engineNativeArtifact: {
      findUnique: vi.fn(async () => ({
        engine: 'playwright',
        artifactJson: nativeArtifactJson(artifact),
        planHash: artifact.artifact.planHash,
        executableHash: artifact.artifact.executableHash,
      })),
    },
  } as unknown as PrismaClient
  return { receipt, request, decision, client, artifact }
}
describe('native wire consumption evidence and exact permission scope', () => {
  it('accepts only matching durable UI decisions and independent opaque wire consumptions', async () => {
    const f = build()
    await expect(
      assertNativePermissionConsumption(f.client, f.receipt, f.artifact, 'case', [id], [id]),
    ).resolves.toBeUndefined()
    await expect(assertNativePermissionConsumption(f.client, f.receipt, f.artifact, 'case', [id], [])).rejects.toThrow()
    await expect(
      assertNativePermissionConsumption(f.client, f.receipt, f.artifact, 'case', [id, id], [id, id]),
    ).rejects.toThrow()
    await expect(
      assertNativePermissionConsumption(f.client, f.receipt, f.artifact, 'foreign', [id], [id]),
    ).rejects.toThrow()
    for (const change of [
      (d: typeof f.decision) => {
        d.status = 'REFUSED'
      },
      (d: typeof f.decision) => {
        d.decisionSource = 'RUNTIME'
      },
      (d: typeof f.decision) => {
        d.path = '/foreign'
      },
      (d: typeof f.decision) => {
        d.stepId = 'foreign'
      },
      (d: typeof f.decision) => {
        d.decidedAt = new Date(d.expiresAt.getTime() + 1)
      },
    ]) {
      const bad = build()
      change(bad.decision)
      await expect(
        assertNativePermissionConsumption(bad.client, bad.receipt, bad.artifact, 'case', [id], [id]),
      ).rejects.toThrow()
    }
    expect(nativeRequestScopeHash(f.receipt, { ...f.request, stepId: 'different' })).not.toBe(f.decision.scopeHash)
  })
  it('requires a per-request policy map bound to the exact retained source; old scope does not imply permission', () => {
    const base = {
      schemaVersion: 'appraise.quality-journey/v1',
      checkpoint: 'START_EXECUTION:env:CHROMIUM',
      nativeTarget: 'playwright',
      automationFramework: 'PLAYWRIGHT',
      targetProjectId: 'project',
      targetFingerprint: 'fixture',
      environmentSnapshotHash: digest('1'),
      executionInputsHash: digest('2'),
      preparedRuntimeCapsuleIds: ['prepared'],
      actions: ['MATERIAL_OR_UNREVIEWED_EFFECT:browser.mouse.click@1'],
      resourceHashes: { prepared: digest('3') },
    }
    expect(qualityJourneyExecutionConsentScopeSchema.safeParse(base).success).toBe(true)
    expect(
      qualityJourneyExecutionConsentScopeSchema.safeParse({
        ...base,
        nativePolicyScopes: { prepared: nativePermissionScope },
      }).success,
    ).toBe(false)
    expect(
      qualityJourneyExecutionConsentScopeSchema.safeParse({
        ...base,
        nativeSourceHashes: { prepared: digest('4') },
        nativePolicyScopes: { foreign: nativePermissionScope },
      }).success,
    ).toBe(false)
    expect(
      qualityJourneyExecutionConsentScopeSchema.safeParse({
        ...base,
        nativeSourceHashes: { prepared: digest('4') },
        nativePolicyScopes: { prepared: nativePermissionScope },
      }).success,
    ).toBe(true)
  })
})
