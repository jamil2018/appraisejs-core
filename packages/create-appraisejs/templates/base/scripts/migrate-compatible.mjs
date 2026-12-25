import { PrismaClient } from '@prisma/client'
import { spawnSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { createRequire } from 'node:module'
import { assertDatabaseCompatibility, databaseCompatibilityUrl } from './lib/database-compatibility.mjs'

try {
  let readiness = await assertDatabaseCompatibility({ allowPending: true })
  if (readiness.status === 'NEW_DATABASE') {
    const { databasePath } = databaseCompatibilityUrl(process.cwd())
    // Prisma deploy can refuse a missing SQLite file. Create only an empty file;
    // migration SQL and Prisma still establish every schema/ledger entry.
    try {
      closeSync(openSync(databasePath, 'wx', 0o600))
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    // Another installer may have created storage after inspection. Recheck it
    // before deploy rather than adopting or overwriting that storage.
    readiness = await assertDatabaseCompatibility({ allowPending: true })
  }
  // Run the CLI through Node. Windows refuses to spawn npx.cmd without a shell.
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js')
  const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    stdio: 'inherit',
    env: process.env,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Database upgrade failed with code ${result.status ?? 1}.`)
  await assertDatabaseCompatibility()
  // Preserve the shipped ownership migration and its checksum. Only a new install
  // has no historical rows that could need its synthetic backfill owner.
  if (readiness.status === 'NEW_DATABASE') {
    const { url } = databaseCompatibilityUrl(process.cwd())
    const prisma = new PrismaClient({ datasources: { db: { url } } })
    try {
      await prisma.targetProject.deleteMany({
        where: {
          id: '00000000-0000-4000-8000-000000000001',
          displayName: 'Legacy AppraiseJS',
          fingerprint: 'sha256:0000000000000000000000000000000000000000000000000000000000000001',
        },
      })
    } finally {
      await prisma.$disconnect()
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
