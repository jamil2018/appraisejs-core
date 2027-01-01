import { createHash, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { prepareReviewedEngineSource } from '@/lib/engine-native/prepare'
import { nativeArtifactManifestHash } from './native-artifact-custody'
import { persistNativeTestRunReport } from './native-test-run-report'
import { verifyStoredNativeRunArtifacts } from './native-artifact-storage'

it('migrates bounded native staged bytes, links the exact report step, and refuses tampering or historical unbound evidence', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'native-storage-custody-'))
  const db = path.join(dir, 'state.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    const project = await createTargetProjectFixture(client, {
      id: randomUUID(),
      kind: 'REMOTE_BLACK_BOX',
      canonicalIdentity: 'owned-artifact-custody',
      displayName: 'Owned fixture',
      fingerprint: 'fixture',
      automationFramework: 'PLAYWRIGHT',
    })
    const env = await client.environment.create({
      data: { targetProjectId: project.id, name: 'Owned', baseUrl: 'http://127.0.0.1:43218' },
    })
    const testcase = await client.testCase.create({
      data: { title: 'Evidence', description: 'Synthetic DB contract', targetProjectId: project.id },
    })
    const run = await client.testRun.create({
      data: {
        name: 'Native report storage contract',
        targetProjectId: project.id,
        environmentId: env.id,
        status: 'RUNNING',
        testCases: { create: { testCaseId: testcase.id, status: 'RUNNING' } },
      },
    })
    const action = (id: string) => ({ id, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) })
    const retained = await prepareReviewedEngineSource({
      repository: new EngineNativeArtifactRepository(client),
      projectId: project.id,
      engine: 'playwright',
      plan: {
        cases: [
          {
            caseId: testcase.id,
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
                stepId: 'snapshot',
                operationId: 'browser.data.diagnostics.capture.page.screenshot',
                version: '1',
                inputs: { variableName: 'image' },
                action: action('browser.data.diagnostics.capture.page.screenshot'),
              },
            ],
          },
        ],
      },
    })
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3n8AAAAASUVORK5CYII=',
      'base64',
    )
    const artifactId = randomUUID(),
      fileName = 'capture.png'
    const descriptor = {
      caseId: testcase.id,
      stepId: 'snapshot',
      artifactId,
      kind: 'screenshot' as const,
      relativePath: 'test-results/case-owned/native-artifacts/' + artifactId + '/' + fileName,
      fileName,
      size: bytes.length,
      sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    }
    const receipt = await client.engineNativeQualificationReceipt.create({
      data: {
        requestId: 'storage-contract',
        testRunId: run.id,
        targetProjectId: project.id,
        artifactHash: retained.artifactHash,
        caseId: testcase.id,
        environmentId: env.id,
        fixtureOrigin: env.baseUrl,
        engine: 'playwright',
        status: 'COMPLETED',
        artifactManifestHash: nativeArtifactManifestHash([descriptor]),
      },
    })
    // Actual DB projection test, not a physical native browser proof.
    const result = {
      cases: [
        {
          caseId: testcase.id,
          status: 'passed' as const,
          steps: [
            { stepId: 'open', status: 'passed' as const },
            { stepId: 'snapshot', status: 'passed' as const },
          ],
        },
      ],
    }
    await client.$transaction(tx =>
      persistNativeTestRunReport(tx, {
        testRunId: run.id,
        projectId: project.id,
        artifact: retained,
        result,
        completedAt: new Date(),
        artifacts: [{ ...descriptor, bytes }],
      }),
    )
    const rows = await verifyStoredNativeRunArtifacts(client, receipt, retained, result, [descriptor])
    expect(rows).toHaveLength(1)
    expect(rows[0].bytes).toEqual(bytes)
    expect((await client.reportStep.findUniqueOrThrow({ where: { id: rows[0].reportStepId } })).matchLocation).toBe(
      'native:snapshot',
    )
    await expect(
      verifyStoredNativeRunArtifacts(client, { ...receipt, artifactManifestHash: null }, retained, result, undefined),
    ).rejects.toThrow()
    await client.engineNativeRunArtifact.update({
      where: { qualificationReceiptId_artifactId: { qualificationReceiptId: receipt.id, artifactId } },
      data: { bytes: new Uint8Array(bytes.length) },
    })
    await expect(verifyStoredNativeRunArtifacts(client, receipt, retained, result, [descriptor])).rejects.toThrow()
  } finally {
    await client.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
}, 120000)
