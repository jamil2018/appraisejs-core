import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { PrismaClient } from '@prisma/client'
import { ROOT_MODULE_UUID } from '../../src/constants/form-opts/module-form-opts'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database'
import { persistScenarioDraft } from '../../src/services/authoring/scenario-draft-service'
import { createModuleInTransaction } from '../../src/services/module/module-service'
import { createTestSuiteInTransaction } from '../../src/services/test-suite/test-suite-service'
import { assertDatabaseCompatibility } from '../lib/database-compatibility.mjs'
import { verifiedDatabaseMigrations } from '../lib/migration-inventory.mjs'
import storage from '../first-scenario-review/storage-v2-pins.json'
import { inspectStoredFirstPublicationV2 } from '../../src/services/authoring/first-publication-v2-reader'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean },
  ) => {
    prepare(sql: string): { all(): Record<string, unknown>[] }
    exec(sql: string): void
    close(): void
  }
}
const root = process.cwd()
const digest = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')

function snapshot(path: string, tables?: string[]) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const names =
      tables ??
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .all()
        .map(row => String(row.name))
    return new Map(
      names.map(name => [
        name,
        db
          .prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"')
          .all()
          .map(row => JSON.stringify(row))
          .sort(),
      ]),
    )
  } finally {
    db.close()
  }
}

test('the V2 side tables upgrade populated V1 storage, preserve its rows and refuse old startup', async () => {
  const work = await mkdtemp(join(tmpdir(), 'appraise-v2-upgrade-'))
  const oldTree = join(work, 'old')
  const database = join(work, 'upgrade.db')
  const backup = join(work, 'backup.db')
  const interrupted = join(work, 'interrupted.db')
  const dbEnv = (path: string) => ({ ...process.env, DATABASE_URL: 'file:' + path })
  const apply = (cwd: string, path: string) =>
    execFileSync(process.execPath, [resolve(root, 'e2e/apply-migrations.mjs')], {
      cwd,
      env: dbEnv(path),
      stdio: 'pipe',
    })
  try {
    const migrations = verifiedDatabaseMigrations(root)
    assert.equal(migrations.at(-1)?.name, storage.migrationName)
    const old = migrations.slice(0, -1)
    await mkdir(join(oldTree, 'prisma', 'migrations'), { recursive: true })
    await Promise.all(
      old.map(({ name }) =>
        cp(join(root, 'prisma/migrations', name), join(oldTree, 'prisma/migrations', name), { recursive: true }),
      ),
    )
    await writeFile(
      join(oldTree, 'prisma/migration-inventory.json'),
      JSON.stringify({ schemaVersion: 1, migrations: old }),
    )
    apply(oldTree, database)
    const db = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
    const targetProjectId = 'v2-older-project'
    let draftId: string, suiteId: string
    try {
      await createTargetProjectFixture(db, {
        id: targetProjectId,
        kind: 'LOCAL_WORKSPACE',
        displayName: 'Existing fixture',
        canonicalIdentity: 'workspace:existing',
        canonicalPath: work,
        fingerprint: 'v2-upgrade-fixture',
      })
      suiteId = await db.$transaction(async tx => {
        const catalog = await createModuleInTransaction(
          tx,
          { name: 'Catalog', parentId: ROOT_MODULE_UUID },
          targetProjectId,
        )
        return (await createTestSuiteInTransaction(tx, { name: 'Checkout', moduleId: catalog.id }, targetProjectId)).id
      })
      draftId = (
        await persistScenarioDraft(
          {
            kind: 'create',
            projectId: targetProjectId,
            suite: { kind: 'existing', id: suiteId },
            requestId: 'f164b5f2-fb84-4fae-8688-bcb65a251c1c',
            content: { title: 'Receipt', description: '' },
          },
          db,
        )
      ).id
    } finally {
      await db.$disconnect()
    }
    await copyFile(database, backup)
    await copyFile(backup, interrupted)
    const before = snapshot(backup)
    const interruptedHash = await digest(interrupted)
    const failing = new DatabaseSync(interrupted)
    try {
      failing.exec('BEGIN IMMEDIATE')
      failing.exec(await readFile(join(root, 'prisma/migrations', storage.migrationName, 'migration.sql'), 'utf8'))
      assert.throws(() => failing.exec('INSERT INTO FirstPublicationProofV2 (kind) VALUES (NULL)'))
      failing.exec('ROLLBACK')
    } finally {
      failing.close()
    }
    assert.equal(await digest(interrupted), interruptedHash)

    apply(root, database)
    const previousTables = [...before.keys()].filter(name => name !== '_prisma_migrations')
    assert.deepEqual(snapshot(database, previousTables), new Map(previousTables.map(name => [name, before.get(name)])))
    const upgradedHash = await digest(database)
    await assert.rejects(assertDatabaseCompatibility({ cwd: oldTree, env: dbEnv(database) }), /Downgrade refused/)
    assert.equal(await digest(database), upgradedHash)
    assert.deepEqual(await assertDatabaseCompatibility({ env: dbEnv(database) }), { status: 'COMPATIBLE', pending: 0 })
    const upgraded = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
    try {
      assert.deepEqual(
        await inspectStoredFirstPublicationV2(upgraded, {
          targetProjectId,
          draftId,
          draftVersion: 1,
          suiteId,
          requestId: 'new-review',
          requestHash: 'a'.repeat(64),
        }),
        { status: 'missing' },
      )
    } finally {
      await upgraded.$disconnect()
    }
    await copyFile(backup, database)
    assert.equal(await digest(database), await digest(backup))
    assert.deepEqual(await assertDatabaseCompatibility({ cwd: oldTree, env: dbEnv(database) }), {
      status: 'COMPATIBLE',
      pending: 0,
    })
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})
