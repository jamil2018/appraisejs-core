import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Prisma, PrismaClient } from '@prisma/client'
import { initializeNewTargetSharedResourceCoverage } from '@/services/coordinator/quality-journey-shared-resource-guard-service'

let migratedTestDatabasePromise: Promise<string> | undefined

export async function prepareMigratedTestDatabase(): Promise<string> {
  migratedTestDatabasePromise ??= (async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-migrated-test-db-'))
    const databasePath = path.join(workspace, 'template.db')
    execFileSync(process.execPath, ['e2e/apply-migrations.mjs'], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: `file:${databasePath}` },
      stdio: 'pipe',
    })
    return databasePath
  })()
  return migratedTestDatabasePromise
}

export async function copyMigratedTestDatabase(databasePath: string): Promise<void> {
  await fs.copyFile(await prepareMigratedTestDatabase(), databasePath)
}

export async function createTargetProjectFixture(
  client: PrismaClient,
  data: Prisma.TargetProjectCreateInput & { id: string },
) {
  return client.$transaction(async tx => {
    await initializeNewTargetSharedResourceCoverage(tx, data.id)
    return tx.targetProject.create({ data })
  })
}

/** Reconstruct a saved Journey from before verified design in a disposable fixture database.
 * Only a pristine design row may be removed. Never use this for live or resumed Journeys. */
export async function seedPreDesignerHistory(client: PrismaClient, journeyId: string) {
  await client.journeyDesign.delete({
    where: { journeyId, version: 0, status: 'WAITING', discoveryRevisionId: null, pendingOperation: null },
  })
}
