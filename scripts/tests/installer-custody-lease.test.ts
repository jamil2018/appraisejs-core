import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { withFixtureInstallerLease } from './fixtures/installer-custody-lease'

async function exercise(runFixture: (root: string, installation: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'installer-custody-fixture-'))
  const installation = join(root, 'installation')
  mkdirSync(join(installation, '.appraise'), { recursive: true, mode: 0o700 })
  writeFileSync(join(installation, 'runtime.bin'), 'disposable runtime bytes')
  writeFileSync(join(root, 'project.db'), 'disposable database bytes')
  try {
    await runFixture(root, installation)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('holds exclusive custody, releases it after success, and permits in-place database changes', () =>
  exercise(async root => {
    await withFixtureInstallerLease(root, async holder => {
      await assert.rejects(
        withFixtureInstallerLease(root, () => assert.fail('second holder')),
        { code: 'EEXIST' },
      )
      writeFileSync(join(root, 'project.db'), 'transaction changed these database bytes')
      holder.assertCurrent()
    })
    assert.equal(existsSync(join(root, 'publish.lease')), false)
    await withFixtureInstallerLease(root, holder => holder.assertCurrent())
  }))

test('refuses replaced database or artifact roots and in-place runtime drift', async () => {
  for (const target of ['database', 'artifacts', 'runtime']) {
    await exercise(async (root, installation) => {
      await assert.rejects(
        withFixtureInstallerLease(root, holder => {
          if (target === 'runtime') writeFileSync(join(installation, 'runtime.bin'), 'changed runtime bytes')
          if (target === 'database') {
            renameSync(join(root, 'project.db'), join(root, 'prior.db'))
            writeFileSync(join(root, 'project.db'), 'disposable database bytes')
          }
          if (target === 'artifacts') {
            renameSync(join(installation, '.appraise'), join(installation, 'old-artifacts'))
            mkdirSync(join(installation, '.appraise'), { mode: 0o700 })
          }
          holder.assertCurrent()
        }),
        /Installer fixture custody lost/,
      )
      assert.equal(existsSync(join(root, 'publish.lease')), false)
    })
  }
})

test('refuses a replaced lease and leaves the replacement intact', () =>
  exercise(async root => {
    const path = join(root, 'publish.lease')
    await assert.rejects(
      withFixtureInstallerLease(root, holder => {
        renameSync(path, join(root, 'prior-lease'))
        mkdirSync(path, { mode: 0o700 })
        holder.assertCurrent()
      }),
      /Installer fixture custody lost/,
    )
    assert.equal(existsSync(path), true)
  }))

test('a failed final custody check rolls back a disposable database transaction', () =>
  exercise(async (root, installation) => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
      DatabaseSync: new (path: string) => {
        exec(sql: string): void
        prepare(sql: string): { get(): { count: number } | undefined }
        close(): void
      }
    }
    const database = join(root, 'project.db')
    rmSync(database)
    const db = new DatabaseSync(database)
    try {
      db.exec('CREATE TABLE FixturePublication (id TEXT PRIMARY KEY)')
      await assert.rejects(
        withFixtureInstallerLease(root, holder => {
          db.exec('BEGIN IMMEDIATE')
          try {
            db.exec("INSERT INTO FixturePublication (id) VALUES ('draft-fixture')")
            writeFileSync(join(installation, 'runtime.bin'), 'unexpected change before commit')
            holder.assertCurrent()
            db.exec('COMMIT')
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
        }),
        /Installer fixture custody lost/,
      )
      assert.equal(db.prepare('SELECT count(*) AS count FROM FixturePublication').get()?.count, 0)
    } finally {
      db.close()
    }
  }))
