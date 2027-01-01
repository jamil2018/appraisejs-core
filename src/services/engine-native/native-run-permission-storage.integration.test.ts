import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import {
  nativePermissionScope,
  nativeRequestScopeHash,
  assertNativePermissionConsumption,
} from './native-run-permission-service'

it('migrates and retains exact native decisions separately from synthetic terminal wire IDs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'native-permission-storage-'))
  const db = path.join(dir, 'state.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    const project = await createTargetProjectFixture(client, {
      id: randomUUID(),
      kind: 'REMOTE_BLACK_BOX',
      canonicalIdentity: 'owned-permission-storage',
      displayName: 'Owned storage fixture',
      fingerprint: 'fixture',
      automationFramework: 'PLAYWRIGHT',
    })
    const env = await client.environment.create({
      data: { targetProjectId: project.id, name: 'Owned', baseUrl: 'http://127.0.0.1:43218' },
    })
    const run = await client.testRun.create({
      data: { name: 'Synthetic ledger only', targetProjectId: project.id, environmentId: env.id },
    })
    const action = (id: string) => ({ id, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) })
    const artifact = await prepareReviewedEngineSource({
      repository: new EngineNativeArtifactRepository(client),
      projectId: project.id,
      engine: 'playwright',
      plan: {
        changesData: true,
        cases: [
          {
            caseId: 'case',
            scenarioRevisionId: 'rev',
            title: 'Owned',
            steps: [
              {
                stepId: 'open',
                operationId: 'browser.navigation.goto',
                version: '1',
                inputs: { url: '/' },
                action: action('browser.navigation.goto'),
              },
              {
                stepId: 'click',
                operationId: 'browser.mouse.click',
                version: '1',
                inputs: { target: '#owned' },
                action: action('browser.mouse.click'),
              },
            ],
          },
        ],
      },
    })
    const receipt = await client.engineNativeQualificationReceipt.create({
      data: {
        requestId: 'ledger-only',
        testRunId: run.id,
        targetProjectId: project.id,
        artifactHash: artifact.artifactHash,
        caseId: 'case',
        environmentId: env.id,
        fixtureOrigin: env.baseUrl,
        engine: 'playwright',
        policyScope: nativePermissionScope,
        status: 'COMPLETED',
      },
    })
    const request = {
      requestId: randomUUID(),
      caseId: 'case',
      stepId: 'click',
      origin: env.baseUrl,
      method: 'POST' as const,
      path: '/checkout',
      expiresAt: '2027-01-01T00:00:10.000Z',
    }
    const scopeHash = nativeRequestScopeHash(receipt, request)
    const decidedAt = new Date('2027-01-01T00:00:02.000Z')
    const data = {
      ...request,
      expiresAt: new Date(request.expiresAt),
      qualificationReceiptId: receipt.id,
      targetProjectId: project.id,
      testRunId: run.id,
      scopeHash,
      status: 'ALLOWED',
      decisionSource: 'UI',
      decidedAt,
      decisionHash: hashRuntimeCapsuleValue({
        scopeHash,
        resolution: 'ALLOWED',
        decisionSource: 'UI',
        decidedAt: decidedAt.toISOString(),
      }),
    }
    await client.engineNativeRunPermission.create({ data })
    await expect(client.engineNativeRunPermission.create({ data })).rejects.toThrow()
    // Unit of storage verification, not a claim that this fixture made a browser request.
    await expect(
      assertNativePermissionConsumption(client, receipt, artifact, 'case', [request.requestId], [request.requestId]),
    ).resolves.toBeUndefined()
    await client.engineNativeRunPermission.update({
      where: { requestId: request.requestId },
      data: { status: 'REFUSED' },
    })
    await expect(
      assertNativePermissionConsumption(client, receipt, artifact, 'case', [request.requestId], [request.requestId]),
    ).rejects.toThrow()
    expect(await client.engineNativeRunPermission.count()).toBe(1)
  } finally {
    await client.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
}, 120000)
