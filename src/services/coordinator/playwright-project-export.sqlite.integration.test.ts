import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'

import { deterministicPlaywrightZip, playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import { exportPlaywrightProject, previewPlaywrightProject } from './playwright-project-export'

it.runIf(process.env.APPRAISE_PREPARED_EXPORT_FIXTURE)(
  'exports the complete approved snapshot and refuses every uncovered or changed active case',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'appraise-project-export-db-'))
    const db = join(dir, 'copy.db')
    await copyFile(process.env.APPRAISE_PREPARED_EXPORT_FIXTURE!, db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    try {
      const initial = await readFile(db)
      const { targetProjectId } = await client.qualityJourney.findFirstOrThrow()
      const first = await exportPlaywrightProject(targetProjectId, client)
      const preview = await previewPlaywrightProject(targetProjectId, client)
      const second = preview.files
      expect(preview.scenarios).toEqual([
        expect.objectContaining({
          title: 'Verify the preseeded guest checkout receipt',
          intent: expect.arrayContaining([expect.stringContaining('Order number: LOCAL-123')]),
        }),
      ])
      expect(playwrightProjectFingerprint(second)).toEqual(playwrightProjectFingerprint(first))
      expect((await deterministicPlaywrightZip(first)).equals(await deterministicPlaywrightZip(second))).toBe(true)
      const manifest = JSON.parse(first.get('appraise-playwright/appraise-project.json')!)
      expect(manifest.scenarios).toHaveLength(1)
      const environments = await client.environment.findMany({ where: { targetProjectId } })
      expect(environments.length).toBeGreaterThan(0)
      for (const environment of environments) {
        expect([...first.values()].join('\n')).not.toContain(environment.baseUrl)
      }
      expect((await readFile(db)).equals(initial)).toBe(true)

      const uncovered = await client.testCase.create({
        data: { title: 'Existing independent case', description: '', targetProjectId },
      })
      const other = await client.testCase.create({
        data: { title: 'Second independent case', description: '', targetProjectId },
      })
      await expect(exportPlaywrightProject(targetProjectId, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: {
          issues: expect.arrayContaining([
            {
              scenarioId: uncovered.id,
              title: 'Existing independent case',
              reason: expect.stringContaining('verified Test preparation'),
            },
            {
              scenarioId: other.id,
              title: 'Second independent case',
              reason: expect.stringContaining('verified Test preparation'),
            },
          ]),
        },
      })
      await client.testCase.updateMany({
        where: { id: { in: [uncovered.id, other.id] } },
        data: { archivedAt: new Date() },
      })
      expect(await exportPlaywrightProject(targetProjectId, client)).toEqual(first)
      await client.testCase.update({
        where: { id: manifest.scenarios[0].testCaseId },
        data: { title: 'Published record edited after approval' },
      })
      await expect(exportPlaywrightProject(targetProjectId, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { issues: [expect.objectContaining({ reason: expect.stringContaining('differs from Preparation') })] },
      })
      await expect(exportPlaywrightProject('missing-project', client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    } finally {
      await client.$disconnect()
      await rm(dir, { recursive: true, force: true })
    }
  },
)
