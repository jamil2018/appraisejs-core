import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { preparedExportEnvironments } from '@/services/coordinator/prepared-native-export'
import {
  prepareJourneyNativeSource,
  readRetainedJourneyNativeSource,
  downloadRetainedJourneyNativeSource,
} from './journey-native-source'

it('refuses a legacy synthetic prepared Journey without the exact materialization source proof for both engines', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'native-journey-source-'))
  const databasePath = path.join(workspace, 'journey.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + databasePath } } })
  try {
    const fixture = await seedPreparedJourneyExecution(client, workspace, {
      consentFixture: true,
      verifiedApproval: true,
      realRuntime: true,
      baseUrl: 'http://127.0.0.1:43127',
      actualOperationId: 'browser.navigation.navigate.to.environment.base.url',
      checkoutFailure: true,
      sealSavedLocators: true,
    })
    const row = await client.qualityJourneyPreparedRuntimeCapsule.findUniqueOrThrow({
      where: { id: fixture.preparedRuntimeCapsuleIds[0] },
    })
    const environment = (await preparedExportEnvironments(fixture.targetProjectId, client))[0]
    for (const engine of ['playwright', 'selenium'] as const) {
      await client.targetProject.update({
        where: { id: fixture.targetProjectId },
        data: { automationFramework: engine === 'playwright' ? 'PLAYWRIGHT' : 'SELENIUM' },
      })
      const selection = {
        targetProjectId: fixture.targetProjectId,
        journeyId: fixture.journeyId,
        capsuleId: row.id,
        capsuleHash: row.capsuleHash,
        environmentId: environment.id,
        environmentHash: environment.hash,
        target: engine,
      }
      // This existing synthetic fixture intentionally seeds old partial lineage; it is not a real approved materialization proof.
      await expect(
        client.$transaction(tx => prepareJourneyNativeSource(tx, selection), { timeout: 30000 }),
      ).rejects.toThrow(/ROW_OR_PROOF_SHAPE/)
      await expect(downloadRetainedJourneyNativeSource(client, selection)).rejects.toThrow(/ROW_OR_PROOF_SHAPE/)
      await expect(client.$transaction(tx => readRetainedJourneyNativeSource(tx, selection))).rejects.toThrow(
        /ROW_OR_PROOF_SHAPE/,
      )
      await expect(
        downloadRetainedJourneyNativeSource(client, {
          ...selection,
          target: engine === 'playwright' ? 'selenium' : 'playwright',
        }),
      ).rejects.toThrow(/project automation engine/)
    }
    expect(await client.engineNativeArtifact.count()).toBe(0)
    expect(await client.engineNativeJourneyBinding.count()).toBe(0)
    expect(await client.testRun.count()).toBe(0)
    expect(await client.qualityJourneyExecutionCycle.count()).toBe(0)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
  } finally {
    await client.$disconnect()
    await rm(workspace, { recursive: true, force: true })
  }
}, 120000)
