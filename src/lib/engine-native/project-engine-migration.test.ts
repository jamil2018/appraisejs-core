import { createRequire } from 'node:module'
// The project pins Node 20 types; its migration rehearsal uses Node 22's built-in SQLite.
type Statement = { run: (...args: Array<string | null>) => unknown; all: () => unknown[]; get: () => unknown }
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec: (sql: string) => void
    prepare: (sql: string) => Statement
    close: () => void
  }
}
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
it('widens the engine on actual previous migrations without losing projects, environments, artifact or history guards', () => {
  const db = new DatabaseSync(':memory:')
  try {
    // Rehearse all prior SQL on an isolated fixture, then migrate retained rows.
    db.exec('PRAGMA foreign_keys=OFF')
    const root = path.resolve('prisma/migrations')
    for (const dir of readdirSync(root, { withFileTypes: true })
      .filter(d => d.isDirectory() && d.name < '20270101040000')
      .map(d => d.name)
      .sort()) {
      db.exec(readFileSync(path.join(root, dir, 'migration.sql'), 'utf8'))
    }
    db.exec('PRAGMA foreign_keys=ON')
    const insert = db.prepare(
      'INSERT INTO TargetProject(id,kind,canonicalIdentity,displayName,fingerprint,updatedAt,automationFramework) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP,?)',
    )
    for (const [id, framework] of [
      ['old-playwright', 'PLAYWRIGHT'],
      ['old-legacy', null],
    ] as const) {
      insert.run(id, 'REMOTE_BLACK_BOX', id, id, id, framework)
      db.prepare(
        "INSERT INTO Environment(id,name,baseUrl,credentialState,updatedAt,targetProjectId) VALUES (?,?,'http://127.0.0.1:43111','NONE',CURRENT_TIMESTAMP,?)",
      ).run(id + '-env', 'fixture', id)
    }
    db.exec(readFileSync(path.join(root, '20270101040000_engine_native_artifact', 'migration.sql'), 'utf8'))
    db.exec(
      "INSERT INTO EngineNativeArtifact(targetProjectId,artifactHash,engine,planHash,executableHash,artifactJson) VALUES ('old-playwright','fixture-artifact','playwright','plan','exec','{}')",
    )
    const before = db
      .prepare("SELECT id,automationFramework FROM TargetProject WHERE id LIKE 'old-%' ORDER BY id")
      .all()
    db.exec(readFileSync(path.join(root, '20270101041000_native_project_engine_choice', 'migration.sql'), 'utf8'))
    expect(
      db.prepare("SELECT id,automationFramework FROM TargetProject WHERE id LIKE 'old-%' ORDER BY id").all(),
    ).toEqual(before)
    expect(db.prepare("SELECT count(*) AS n FROM Environment WHERE id LIKE 'old-%'").get()).toMatchObject({ n: 2 })
    expect(
      db.prepare("SELECT count(*) AS n FROM EngineNativeArtifact WHERE artifactHash='fixture-artifact'").get(),
    ).toMatchObject({ n: 1 })
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name='CoverageDecision_project_history'",
        )
        .get(),
    ).toMatchObject({ n: 1 })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    db.exec(
      "INSERT INTO TargetProject(id,kind,canonicalIdentity,displayName,fingerprint,updatedAt,automationFramework) VALUES ('new-selenium','REMOTE_BLACK_BOX','new-selenium','new-selenium','new-selenium',CURRENT_TIMESTAMP,'SELENIUM')",
    )
    expect(() => db.exec("UPDATE TargetProject SET automationFramework='CYPRESS' WHERE id='new-selenium'")).toThrow()
  } finally {
    db.close()
  }
}, 30000)
