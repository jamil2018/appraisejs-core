import { mkdtemp, rm, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { exportPreparedNativeSource, preparedExportEnvironments } from './prepared-native-export'

// Same pre-run database retained by the Chromium checkout pilot. Each target exports
// from an isolated copy, with no managed execution or permission side effects.
it.runIf(process.env.APPRAISE_PREPARED_EXPORT_FIXTURE)(
  'exports the original approved steps and rejects a stale or foreign selection',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'appraise-export-'))
    const db = join(dir, 'copy.db')
    await copyFile(process.env.APPRAISE_PREPARED_EXPORT_FIXTURE!, db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    try {
      const row = await client.qualityJourneyPreparedRuntimeCapsule.findFirstOrThrow()
      const envs = await preparedExportEnvironments(row.targetProjectId, client)
      expect(envs.length).toBeGreaterThan(0)
      const env = envs[0]
      const input = {
        targetProjectId: row.targetProjectId,
        journeyId: row.journeyId,
        capsuleId: row.id,
        capsuleHash: row.capsuleHash,
        environmentId: env.id,
        environmentHash: env.hash,
        target: 'playwright',
      }
      const counts = () =>
        Promise.all([
          client.testRun.count(),
          client.qualityJourneyExecutionConsent.count(),
          client.qualityJourneyCommand.count(),
          client.qualityJourneyExecutionCycle.count(),
          client.qualityJourneyArtifact.count(),
        ])
      const before = await counts()
      for (const target of ['playwright', 'selenium']) {
        const result = await exportPreparedNativeSource({ ...input, target }, client)
        expect(result.filename).toBe('appraise.' + target + '.cjs')
        expect(result.source).toContain(env.baseUrl)
        expect(result.approvedStepIds).toEqual(
          JSON.parse(row.manifestJson).steps.map((step: { stepId: string }) => step.stepId),
        )
        expect(await exportPreparedNativeSource({ ...input, target }, client)).toEqual(result)
      }
      for (const delta of [
        { environmentHash: 'sha256:' + 'a'.repeat(64) },
        { environmentId: 'missing' },
        { targetProjectId: 'foreign' },
        { journeyId: 'foreign' },
        { capsuleHash: 'sha256:' + 'a'.repeat(64) },
        { target: 'unknown' },
      ])
        await expect(exportPreparedNativeSource({ ...input, ...delta }, client)).rejects.toThrow()
      expect(await counts()).toEqual(before)
    } finally {
      await client.$disconnect()
      await rm(dir, { recursive: true, force: true })
    }
  },
)
it('requires an explicit scoped capsule, environment snapshot and native framework', async () => {
  await expect(exportPreparedNativeSource({ target: 'playwright' })).rejects.toMatchObject({ code: 'VALIDATION' })
})
