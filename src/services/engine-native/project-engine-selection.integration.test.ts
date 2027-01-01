import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { it, expect } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { selectUnconfiguredProjectEngine } from './project-engine-selection'
it.each(['PLAYWRIGHT', 'SELENIUM'] as const)(
  'chooses %s for an unconfigured project and refuses a silent engine switch',
  async engine => {
    const dir = await mkdtemp(path.join(tmpdir(), 'native-engine-choice-'))
    const db = path.join(dir, 'test.db')
    await copyMigratedTestDatabase(db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    try {
      const id = randomUUID()
      await createTargetProjectFixture(client, {
        id,
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'legacy:' + id,
        fingerprint: id,
        displayName: 'Unconfigured',
        automationFramework: null,
      })
      expect(await selectUnconfiguredProjectEngine(id, engine, client)).toMatchObject({
        id,
        automationFramework: engine,
      })
      expect(await selectUnconfiguredProjectEngine(id, engine, client)).toMatchObject({ automationFramework: engine })
      await expect(
        selectUnconfiguredProjectEngine(id, engine === 'PLAYWRIGHT' ? 'SELENIUM' : 'PLAYWRIGHT', client),
      ).rejects.toThrow(/already has an engine/)
      expect(await client.engineNativeArtifact.count({ where: { targetProjectId: id } })).toBe(0)
    } finally {
      await client.$disconnect()
      await rm(dir, { recursive: true, force: true })
    }
  },
  30000,
)
