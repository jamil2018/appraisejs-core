// Run explicitly with tsx. Synthetic, temporary databases only.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { strict as assert } from 'node:assert'
import { PrismaClient } from '@prisma/client'
import { record, snapshot } from '../src/services/project-memory/ledger'
import { digest } from '../src/services/project-memory/contracts'
import { eligibleForScope } from '../src/services/project-memory/types'

type DatabaseSync = {
  prepare(sql: string): {
    run(...values: unknown[]): void
    get(): Record<string, unknown> | undefined
    all(...values: unknown[]): Record<string, unknown>[]
  }
  exec(sql: string): void
  close(): void
}
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => DatabaseSync
}
const index = 'memory_scope_kind_time'
const file = mkdtempSync(join(tmpdir(), 'memory-scale-'))
const projectId = 'scale'
const scope = { projectId, accountKey: 'synthetic' }
const claim = {
  subject: 'Account access',
  property: 'Member access',
  kind: 'ASSERTION' as const,
  route: '/admin',
  value: 'Approved users',
  binding: 'fixture',
  sourceId: '',
  predecessor: '',
  confirm: true,
  environmentId: '',
}
const ms = (t: number) => +(performance.now() - t).toFixed(2)
const stats = (times: number[]) => ({
  median: times.sort((a, b) => a - b)[Math.floor(times.length / 2)],
  max: times.at(-1),
})
function seed(sql: DatabaseSync, start: number, stop: number) {
  const insert = sql.prepare(
    'INSERT INTO ProjectMemoryRevision(id,targetProjectId,entitlement,kind,sourceId,revision,sourceGroup,environmentId,scopeVersion,route,identity,authority,recordedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
  )
  const begin = performance.now()
  sql.exec('BEGIN')
  for (let i = start; i < stop; i++) {
    const id = digest(i)
    const source = 'source-' + (i % 631)
    insert.run(
      id,
      i % 11 ? 'scale' : 'other',
      i % 7 ? 'project' : 'another',
      ['TEST', 'RESULT', 'OBSERVATION', 'REQUIREMENT'][i % 4],
      source,
      id,
      source,
      '',
      0,
      '/page' + (i % 17),
      digest(source),
      'UNKNOWN',
      1700000000000 + i,
    )
  }
  sql.exec('COMMIT')
  return ms(begin)
}
function pages(sql: DatabaseSync) {
  return (
    Number(sql.prepare('PRAGMA page_count').get()!.page_count) *
    Number(sql.prepare('PRAGMA page_size').get()!.page_size)
  )
}

async function run(indexed: boolean) {
  const dbPath = join(file, String(indexed) + '.db')
  execFileSync(process.execPath, ['e2e/apply-migrations.mjs'], {
    env: { ...process.env, DATABASE_URL: 'file:' + dbPath },
    stdio: 'pipe',
  })
  const sql = new DatabaseSync(dbPath)
  if (!indexed) sql.exec('DROP INDEX ' + index)
  const db = new PrismaClient({
    datasourceUrl: 'file:' + dbPath,
    log: [{ emit: 'event', level: 'query' }],
    transactionOptions: { timeout: 60000 },
  })
  const plans = new Set<string>()
  let trace = false
  db.$on('query', e => {
    if (!trace || !e.query.startsWith('SELECT') || !e.query.includes('ProjectMemoryRevision')) return
    const plan = sql.prepare('EXPLAIN QUERY PLAN ' + e.query).all(...JSON.parse(e.params))
    plans.add(plan.map(p => p.detail).join(' / '))
  })
  try {
    for (const id of ['scale', 'other'])
      await db.targetProject.create({
        data: { id, kind: 'LOCAL_WORKSPACE', canonicalIdentity: id, displayName: id, fingerprint: id },
      })
    const read = () => db.$transaction(tx => snapshot(tx, scope))
    const write = (value: string, predecessor = '') =>
      db.$transaction(async tx => record(tx, scope, { ...claim, value, predecessor }, await snapshot(tx, scope)))
    let prior = await write('Approved users')
    assert.equal(prior, await write('Approved users'))
    // Exercise a nontrivial decision set in addition to inactive artifact history.
    await db.$transaction(async tx => {
      const view = await snapshot(tx, scope)
      for (let i = 0; i < 180; i++) {
        await record(tx, scope, { ...claim, subject: 'Access ' + i, route: '/page' + (i % 17), confirm: false }, view)
      }
    })
    const stages = []
    let previous = 0
    for (const count of [1000, 10000, 100000]) {
      const ingest = seed(sql, previous, count)
      previous = count
      trace = true
      const view = await read()
      trace = false
      assert.deepEqual(
        view.entries.filter(e => eligibleForScope(e, '', '/admin')).map(e => e.id),
        [prior],
      )
      assert.equal(view.entries.filter(e => eligibleForScope(e, '', '/other')).length, 0)
      assert.equal(view.partial, true)
      const reads = [],
        updates = []
      for (let i = 0; i < 9; i++) {
        let t = performance.now()
        const current = await read()
        reads.push(ms(t))
        assert.equal(current.entries.filter(e => e.shareable).length, 181)
        t = performance.now()
        prior = await write('Approved users ' + count + ' ' + i, prior)
        updates.push(ms(t))
      }
      const bytes = pages(sql)
      stages.push({ count, addedMs: ingest, bytes, readMs: stats(reads), replaceMs: stats(updates) })
    }
    const free = Number(sql.prepare('PRAGMA freelist_count').get()!.freelist_count)
    const before = pages(sql)
    if (indexed) sql.exec('DROP INDEX ' + index)
    const indexBytes = indexed
      ? (Number(sql.prepare('PRAGMA freelist_count').get()!.freelist_count) - free) *
        Number(sql.prepare('PRAGMA page_size').get()!.page_size)
      : 0
    return { indexed, stages, plans: [...plans], indexBytes, bytesBeforeDrop: before }
  } finally {
    await db.$disconnect()
    sql.close()
  }
}
async function main() {
  try {
    console.log(
      JSON.stringify(
        {
          sqlite: new DatabaseSync(':memory:').prepare('SELECT sqlite_version() AS version').get(),
          baseline: await run(false),
          comparison: await run(true),
        },
        null,
        2,
      ),
    )
  } finally {
    rmSync(file, { recursive: true, force: true })
  }
}
void main()
