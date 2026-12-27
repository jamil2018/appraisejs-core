import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import type { DesignProbe } from '@/lib/quality-journey/designer'
import { checkpoint, lookupCandidate, recordVerification, verifyPin } from './journey-design-knowledge'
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

async function saveObservation(run: ReturnType<typeof scope>, state: ObserverObservation) {
  await db.journeyObservation.create({
    data: {
      ...run,
      id: state.id,
      scopeHash,
      contextJson: JSON.stringify(context),
      signature: state.signature,
      digest: hash(state),
      route: state.route,
      generation: state.generation,
      capturedAt: new Date(state.capturedAt),
      snapshotJson: JSON.stringify(state),
    },
  })
}

async function observe(id: string, name = 'Inventory', run = scope(id)) {
  await saveObservation(run, {
    id,
    complete: true,
    capturedAt: new Date().toISOString(),
    route: probe.route,
    generation: 1,
    signature: hash(name),
    digest: hash(id),
    tree: [{ role: 'heading', name, region: 'main', enabled: true, ref: 'r1', parent: null, locator: 'h1' }],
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

it.each(['activate', 'type', 'search', 'empty'] as const)(
  'binds %s to the observed control, transition and final page',
  async kind => {
    const run = scope('first')
    const search = kind === 'search' || kind === 'empty'
    const targetRole = kind === 'activate' ? 'button' : 'textbox'
    const fieldName = search ? 'Search' : kind === 'activate' ? 'Show inventory' : 'Filter inventory'
    const request: DesignProbe = {
      ...probe,
      id: kind,
      kind,
      region: 'main',
      fieldName,
      ...(!search && { targetRole }),
      ...(kind !== 'activate' && { query: 'Plum' }),
    }
    const control = {
      role: search ? 'searchbox' : targetRole,
      name: fieldName,
      region: 'main',
      enabled: true,
      ref: 'control',
      parent: null,
      locator: kind === 'activate' ? 'button' : 'input',
    } as const
    const signal = { ...control, name: 'Inventory', ref: 'signal', locator: 'h1', role: 'heading' }
    const before: ObserverObservation = {
      id: 'start',
      route: request.route,
      generation: 1,
      capturedAt: new Date().toISOString(),
      complete: true,
      signature: hash('start'),
      digest: hash('start'),
      tree: [control],
    }
    const route = kind === 'type' ? request.route : '/catalog'
    const action = kind === 'activate' ? 'activate' : search ? 'submit' : 'fill'
    const after: ObserverObservation = {
      ...before,
      route,
      id: 'end',
      generation: search ? 3 : 2,
      tree: [signal],
      transition: {
        action,
        beforeId: search ? 'filled' : before.id,
        targetRef: control.ref,
        documentChanged: false,
        ...(kind === 'type' && { inputAccepted: true }),
      },
    }
    await saveObservation(run, before)
    if (search) {
      await saveObservation(run, {
        ...before,
        id: 'filled',
        generation: 2,
        transition: {
          action: 'fill',
          beforeId: before.id,
          targetRef: control.ref,
          documentChanged: false,
          inputAccepted: true,
        },
      })
      await checkpoint(db, run, 'fill', 'DONE', { probeId: request.id })
    }
    await saveObservation(run, after)
    const check: ObserverCheck = {
      probeId: request.id,
      status: 'VERIFIED',
      reason: 'TRANSITION_OBSERVED',
      subject: fieldName,
      signal: signal.name,
      observationIds: [before.id, ...(search ? ['filled'] : []), after.id],
      beforeId: before.id,
      afterId: after.id,
      targetRef: control.ref,
      signalRef: signal.ref,
      bindings: {
        field: control.locator,
        result: signal.locator,
        destination: route + '?view=Fresh%20fruit#items',
        ...(search && { mode: 'keyboard' }),
        ...(kind === 'empty' && { emptyResults: 'article' }),
      },
    }
    const verify = (candidate: ObserverCheck) => recordVerification(db, run, scopeHash, request, candidate)
    await expect(verify(check)).rejects.toThrow(/stale/)
    await checkpoint(db, run, action, 'DONE', { probeId: request.id })
    if (kind === 'activate') {
      const name = 'Save inventory'
      await saveObservation(run, { ...before, id: 'save', tree: [{ ...control, name }] })
      await saveObservation(run, {
        ...after,
        id: 'saved',
        transition: { ...after.transition!, beforeId: 'save' },
      })
      const guarded = { ...request, id: 'save-inventory', fieldName: name }
      await checkpoint(db, run, action, 'DONE', { probeId: guarded.id })
      const result = {
        ...check,
        probeId: guarded.id,
        subject: name,
        beforeId: 'save',
        afterId: 'saved',
        observationIds: ['save', 'saved'],
      }
      // A run may ask only for a change that the browser really held.
      await expect(
        recordVerification(db, run, scopeHash, guarded, {
          ...result,
          bindings: { ...check.bindings, permission: 'ask' },
        }),
      ).rejects.toThrow(/stale/)
      await expect(recordVerification(db, run, scopeHash, guarded, result)).resolves.toMatchObject({
        status: 'VERIFIED',
      })
    }
    for (const override of [
      { permission: 'approved' },
      { field: 'other' },
      { result: 'p' },
      { destination: '/other' },
      { destination: '//foreign.invalid/catalog' },
      { destination: '/path/..' + route },
      { mode: 'keyboard', submit: 'button' },
    ]) {
      await expect(verify({ ...check, bindings: { ...check.bindings, ...override } })).rejects.toThrow(/stale/)
    }
    if (!search) {
      for (const role of ['searchbox', 'textbox']) {
        const misleading = { ...after, id: role, tree: [{ ...signal, role }] }
        await saveObservation(run, misleading)
        await expect(verify({ ...check, afterId: role, observationIds: [before.id, role] })).rejects.toThrow(/stale/)
      }
      await saveObservation(run, { ...before, id: 'unchanged', tree: [control, signal] })
      await saveObservation(run, {
        ...after,
        id: 'unchanged-end',
        transition: { ...after.transition!, beforeId: 'unchanged' },
      })
      await expect(
        verify({
          ...check,
          beforeId: 'unchanged',
          afterId: 'unchanged-end',
          observationIds: ['unchanged', 'unchanged-end'],
        }),
      ).rejects.toThrow(/stale/)
    }
    const row = await verify(check)
    const pinned = await verifyPin(db, run, scopeHash, request, row)
    expect(pinned.bindings).toEqual(check.bindings)
    const changed = { ...check, bindings: { ...check.bindings, destination: route + '?view=other' } }
    await expect(
      verifyPin(db, run, scopeHash, request, { ...row, resultJson: JSON.stringify(changed) }),
    ).rejects.toThrow(/stale/)
  },
)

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

it('checks new text on a control that an earlier Journey used, and still reports a control that changed', async () => {
  const click = (expected: string): DesignProbe => ({
    ...probe,
    id: 'click',
    kind: 'activate',
    region: 'main',
    targetRole: 'button',
    fieldName: 'Standard delivery',
    expected,
  })
  const button = {
    role: 'button',
    name: 'Standard delivery',
    region: 'main',
    enabled: true,
    ref: 'control',
    parent: null,
    locator: 'button',
  } as const
  async function check(
    journey: string,
    run: string,
    expected: string,
  ): Promise<[ReturnType<typeof scope>, ObserverCheck]> {
    const at = { ...scope(journey), runId: run }
    const before: ObserverObservation = {
      id: run + '-before',
      route: probe.route,
      generation: 1,
      capturedAt: new Date().toISOString(),
      complete: true,
      signature: hash(run),
      digest: hash(run),
      tree: [button],
    }
    const after: ObserverObservation = {
      ...before,
      id: run + '-after',
      generation: 2,
      tree: [button, { ...button, role: 'status', name: expected, ref: 'signal', locator: 'output' }],
      transition: { action: 'activate', beforeId: before.id, targetRef: 'control', documentChanged: false },
    }
    await saveObservation(at, before)
    await saveObservation(at, after)
    await checkpoint(db, at, 'activate', 'DONE', { probeId: 'click' })
    return [
      at,
      {
        probeId: 'click',
        status: 'VERIFIED',
        reason: 'OBSERVED_CHANGE',
        subject: button.name,
        signal: expected,
        observationIds: [before.id, after.id],
        beforeId: before.id,
        afterId: after.id,
        targetRef: 'control',
        signalRef: 'signal',
        bindings: { field: 'button', result: 'output' },
      },
    ]
  }
  const record = async (journey: string, run: string, expected: string) => {
    const [at, result] = await check(journey, run, expected)
    return recordVerification(db, at, scopeHash, click(expected), result)
  }
  const [arrival, total] = ['Arrives in 5 days', 'Total: $25']

  const first = await record('first', 'a', arrival)
  const second = await record('second', 'b', total)
  expect(second).toMatchObject({ status: 'VERIFIED', reason: 'OBSERVED_CHANGE' })
  expect(second.claimRevisionId).not.toBe(first.claimRevisionId)
  expect(await db.journeyDesignQuestion.count()).toBe(0)
  // Both results stay usable, and a later Journey reuses the one for its own text.
  await expect(verifyPin(db, scope('first'), scopeHash, click(arrival), first)).resolves.toMatchObject({
    signal: arrival,
  })
  await expect(verifyPin(db, scope('second'), scopeHash, click(total), second)).resolves.toMatchObject({
    signal: total,
  })
  expect((await record('third', 'c', arrival)).claimRevisionId).toBe(first.claimRevisionId)

  // Earlier versions saved the second Journey's check as a conflict with the first result.
  const conflict = {
    ...second,
    claimRevisionId: first.claimRevisionId,
    status: 'MISMATCH',
    reason: 'STORED_CLAIM_DIFFERS',
  }
  await db.journeyVerification.create({ data: { ...conflict, id: 'old-false-conflict', runId: 'old' } })
  await expect(verifyPin(db, scope('first'), scopeHash, click(arrival), first)).resolves.toMatchObject({
    signal: arrival,
  })

  // A conflict about the same text still counts.
  const { resultJson } = first
  await db.journeyVerification.create({ data: { ...conflict, id: 'real-conflict', runId: 'real', resultJson } })
  await expect(verifyPin(db, scope('first'), scopeHash, click(arrival), first)).rejects.toThrow(/stale/)
  expect(await record('third', 'd', arrival)).toMatchObject({ status: 'MISMATCH', reason: 'STORED_CLAIM_DIFFERS' })
})

it('reports a potential regression when text that an earlier Journey verified no longer appears', async () => {
  await recordVerification(db, scope('first'), scopeHash, probe, await observe('first'))
  const missing: ObserverCheck = {
    ...(await observe('second', 'Stock')),
    status: 'UNRESOLVED',
    reason: 'TARGET_NOT_FOUND',
    signal: 'No reliable observation',
    targetRef: null,
    signalRef: null,
    bindings: {},
  }
  expect((await recordVerification(db, scope('second'), scopeHash, probe, missing)).status).toBe('UNRESOLVED')
  expect(await db.journeyDesignCheckpoint.count({ where: { operation: 'potential_regression' } })).toBe(1)
  expect(await db.journeyDesignQuestion.findFirst()).toMatchObject({ open: true, reason: 'TARGET_NOT_FOUND' })
})
