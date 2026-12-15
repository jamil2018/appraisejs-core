import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import type { DesignProbe } from '@/lib/quality-journey/designer'
import { lookupCandidate, recordVerification, verifyPin } from './journey-design-knowledge'
import type { ObserverCheck, ObserverObservation } from './journey-observer-contract'

let root: string, db: PrismaClient
const context = { origin: 'https://owned.invalid', access: 'ANONYMOUS', project: 'local', version: 1 }
const scopeHash = hash(context)
const probe: DesignProbe = {
  id: 'inspect',
  kind: 'inspect',
  route: '/items',
  requirementIds: ['inventory'],
  expected: 'Inventory',
}
const scope = (journeyId: string) => ({
  journeyId,
  targetProjectId: 'local',
  discoveryRevisionId: 'discovery-' + journeyId,
  runId: 'run-' + journeyId,
})
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'verified-journey-'))
  const path = join(root, 'journeys.db')
  await copyMigratedTestDatabase(path)
  db = new PrismaClient({ datasources: { db: { url: 'file:' + path } } })
  await db.targetProject.create({
    data: {
      id: 'local',
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'path:' + root,
      canonicalPath: root,
      displayName: 'Inventory',
      fingerprint: scopeHash,
    },
  })
  for (const id of ['first', 'second', 'third']) {
    await db.qualityJourney.create({
      data: {
        id,
        targetProjectId: 'local',
        rootIdempotencyKey: id,
        rootRequestHash: scopeHash,
        activeCycleId: id,
        stateHash: scopeHash,
      },
    })
    await db.journeyDesign.create({ data: { journeyId: id, targetProjectId: 'local' } })
  }
})
afterEach(async () => {
  await db.$disconnect()
  await rm(root, { recursive: true, force: true })
})

async function observe(id: string, name = 'Inventory', run = scope(id)) {
  const state: ObserverObservation = {
    id,
    complete: true,
    capturedAt: new Date().toISOString(),
    route: probe.route,
    generation: 1,
    signature: hash(name),
    digest: hash(id),
    tree: [{ role: 'heading', name, region: 'main', enabled: true, ref: 'r1', parent: null, locator: 'h1' }],
  }
  await db.journeyObservation.create({
    data: {
      ...run,
      id,
      scopeHash,
      contextJson: JSON.stringify(context),
      signature: state.signature,
      digest: hash(state),
      route: state.route,
      generation: 1,
      capturedAt: new Date(state.capturedAt),
      snapshotJson: JSON.stringify(state),
    },
  })
  const result: ObserverCheck = {
    probeId: probe.id,
    status: 'VERIFIED',
    reason: 'UNIQUE_VISIBLE_TARGET',
    subject: 'Visible control',
    signal: name,
    observationIds: [id],
    beforeId: id,
    afterId: id,
    targetRef: 'r1',
    signalRef: 'r1',
    bindings: { result: 'h1' },
  }
  return result
}

it('requires a new local observation before reuse and rejects swapped digests or scope', async () => {
  const original = await observe('first')
  const a = await recordVerification(db, scope('first'), scopeHash, probe, original)
  await expect(recordVerification(db, scope('second'), scopeHash, probe, original)).rejects.toThrow(/stale/)
  expect(await lookupCandidate(db, 'foreign', scopeHash, probe)).toBeNull()
  expect(await lookupCandidate(db, 'local', hash({ ...context, version: 2 }), probe)).toBeNull()
  const b = await recordVerification(db, scope('second'), scopeHash, probe, await observe('second'))
  expect(a.claimRevisionId).toEqual(b.claimRevisionId)
  expect(a.evidenceHash).not.toEqual(b.evidenceHash)
  const { journeyId, targetProjectId, discoveryRevisionId } = scope('second')
  const binding = { journeyId, targetProjectId, discoveryRevisionId }
  expect((await verifyPin(db, binding, scopeHash, probe, b)).observationId).toBe('second')
  await expect(verifyPin(db, binding, scopeHash, probe, a)).rejects.toThrow(/stale/)
  await expect(verifyPin(db, binding, scopeHash, probe, { ...b, evidenceHash: a.evidenceHash })).rejects.toThrow(
    /stale/,
  )
  await expect(
    recordVerification(db, scope('third'), scopeHash, { ...probe, kind: 'fill' }, await observe('third')),
  ).rejects.toThrow(/stale/)
})
it('reopens one conflict and requires a live successor even after expected change', async () => {
  const a = await recordVerification(db, scope('first'), scopeHash, probe, await observe('first'))
  const changed = { ...(await observe('second')), subject: 'Different control' }
  const b = await recordVerification(db, scope('second'), scopeHash, probe, changed)
  expect(b.status).toBe('MISMATCH')
  const question = await db.journeyDesignQuestion.findFirstOrThrow()
  await db.journeyDesignQuestion.update({
    where: { id: question.id },
    data: { choice: 'Expected change', open: false },
  })
  expect(await db.journeyProductClaim.count()).toBe(1)
  await recordVerification(db, { ...scope('second'), runId: 'retry' }, scopeHash, probe, {
    ...changed,
    status: 'UNRESOLVED',
    reason: 'PARTIAL_RENDER',
    observationIds: [],
    beforeId: null,
    afterId: null,
  })
  expect(await db.journeyDesignQuestion.findMany()).toMatchObject([{ id: question.id, open: true }])
  await db.journeyDesignQuestion.update({
    where: { id: question.id },
    data: { choice: 'Expected change', open: false },
  })
  const fresh = { ...scope('second'), runId: 'fresh' }
  const old = await db.journeyObservation.findUniqueOrThrow({ where: { id: 'second' } })
  const snapshot = { ...JSON.parse(old.snapshotJson), id: 'fresh' }
  await db.journeyObservation.create({
    data: { ...old, id: 'fresh', runId: 'fresh', digest: hash(snapshot), snapshotJson: JSON.stringify(snapshot) },
  })
  const c = await recordVerification(db, fresh, scopeHash, probe, {
    ...changed,
    beforeId: 'fresh',
    afterId: 'fresh',
    observationIds: ['fresh'],
  })
  expect(c.status).toBe('VERIFIED')
  expect(c.claimRevisionId).not.toBe(a.claimRevisionId)
  expect(await db.journeyProductClaim.findUnique({ where: { id: a.claimRevisionId! } })).toMatchObject({
    signal: 'Inventory',
  })
})
it('rolls back the additive migration without altering legacy authority or idempotency', async () => {
  const sql = await readFile('prisma/migrations/20261215010000_journey_verified_design/migration.sql', 'utf8')
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
    DatabaseSync: new (file: string) => {
      exec(statement: string): void
      prepare(statement: string): { all(): unknown[] }
      close(): void
    }
  }
  const connection = new DatabaseSync(join(root, 'rollback.db'))
  try {
    connection.exec(
      "CREATE TABLE QualityJourney(id TEXT,targetProjectId TEXT,stateHash TEXT,PRIMARY KEY(id,targetProjectId)); INSERT INTO QualityJourney VALUES('active','local','approved');BEGIN;",
    )
    connection.exec(sql)
    expect(() =>
      connection.exec(
        "INSERT INTO JourneyDesign(journeyId,targetProjectId,updatedAt) VALUES('active','foreign',CURRENT_TIMESTAMP)",
      ),
    ).toThrow(/FOREIGN KEY/)
    connection.exec('ROLLBACK')
    expect(connection.prepare('SELECT * FROM QualityJourney').all()).toEqual([
      { id: 'active', targetProjectId: 'local', stateHash: 'approved' },
    ])
    expect(connection.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'Journey%'").all()).toHaveLength(0)
  } finally {
    connection.close()
  }
})

it('requires a scoped question and another check when a different Journey disputes the reviewed claim', async () => {
  const first = scope('first')
  const original = await recordVerification(db, first, scopeHash, probe, await observe('first'))
  const { journeyId, targetProjectId, discoveryRevisionId } = first
  const identity = { journeyId, targetProjectId, discoveryRevisionId }
  const conflict = await recordVerification(db, scope('second'), scopeHash, probe, {
    ...(await observe('second')),
    subject: 'Different control',
  })
  expect(conflict.status).toBe('MISMATCH')
  await expect(verifyPin(db, identity, scopeHash, probe, original)).rejects.toThrow(/stale/)
  const recheck = { ...identity, runId: 'recheck' }
  const finding = await recordVerification(
    db,
    recheck,
    scopeHash,
    probe,
    await observe('recheck', 'Inventory', recheck),
    original,
  )
  expect(finding.status).toBe('MISMATCH')
  const question = await db.journeyDesignQuestion.findFirstOrThrow({ where: identity })
  await db.journeyDesignQuestion.update({
    where: { id: question.id },
    data: { choice: 'Different context or data', open: false },
  })
  await expect(verifyPin(db, identity, scopeHash, probe, original)).rejects.toThrow(/stale/)
  const fresh = { ...identity, runId: 'fresh' }
  const verified = await recordVerification(
    db,
    fresh,
    scopeHash,
    probe,
    await observe('fresh', 'Inventory', fresh),
    original,
    finding.id,
  )
  expect(verified.reason).toBe('RECONCILED_MATCH')
  expect(verified.claimRevisionId).toBe(original.claimRevisionId)
  expect((await verifyPin(db, identity, scopeHash, probe, original)).observationId).toBe('first')
  expect((await verifyPin(db, identity, scopeHash, probe, verified)).observationId).toBe('fresh')
})
