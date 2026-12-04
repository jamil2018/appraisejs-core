import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

import { openDispatchFixture } from './fixtures/manual-ci-dispatch/contract.mjs'

const north = 'fixture-north'
const south = 'fixture-south'
const inputs = { environment: 'disposable-loopback' }

async function useFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-dispatch-test-'))
  let fixture = openDispatchFixture(directory)
  t.after(async () => {
    fixture.close()
    await rm(directory, { force: true, recursive: true })
  })
  return {
    get fixture() {
      return fixture
    },
    restart() {
      fixture.close()
      fixture = openDispatchFixture(directory)
      return fixture
    },
  }
}

test('review is typed, has exact scope, and cannot be started by a same-name project or inferred consent', async t => {
  const { fixture } = await useFixture(t)
  const saved = await fixture.review(north, inputs)
  assert.equal(saved.scope.repository, 'north/receipt')
  assert.equal(saved.scope.workflowPath, '.github/workflows/appraise-playwright.yml')
  assert.equal(saved.scope.revision, 'a'.repeat(40))
  assert.equal(saved.scope.accountId, 42)
  assert.equal(saved.scope.environment, inputs.environment)
  const other = await fixture.review(south, inputs)
  assert.equal(saved.scope.projectName, other.scope.projectName)
  assert.notEqual(saved.scope.repositoryId, other.scope.repositoryId)
  await assert.rejects(fixture.review(north, { environment: 'production' }))
  assert.equal((await fixture.confirm(north, { review: saved.id })).state, 'invalid-confirmation')
  assert.equal(
    (await fixture.confirm(north, { review: saved.id, confirmed: true, environment: 'production' })).state,
    'invalid-confirmation',
  )
  assert.equal((await fixture.confirm(south, { review: saved.id, confirmed: true })).state, 'wrong-scope')
  assert.equal((await fixture.reconcile(north, saved.id)).state, 'unconfirmed')
  assert.deepEqual(fixture.calls(), [])
})

test('two concurrent confirmations share one durable claim and exact attempt after restart', async t => {
  const context = await useFixture(t)
  const { fixture } = context
  const { id } = await fixture.review(north, inputs)
  const confirmation = { review: id, confirmed: true }
  const results = await Promise.all([fixture.confirm(north, confirmation), fixture.confirm(north, confirmation)])
  assert.ok(results.some(outcome => outcome.state === 'passed'))
  assert.ok(results.every(outcome => ['passed', 'unknown'].includes(outcome.state)))
  const restarted = context.restart()
  assert.deepEqual(await restarted.confirm(north, confirmation), { state: 'passed', id: 7301, attempt: 1 })
  assert.equal(restarted.calls().filter(call => call.operation === 'dispatch').length, 1)
  assert.equal(restarted.storedAttempts().length, 1)
})

test('account, rights, repository or workflow drift during review prevents dispatch', async t => {
  for (const scope of [{ accountId: 99 }, { dispatchAllowed: false }, { repositoryId: 419 }, { workflowId: 472 }]) {
    await t.test(JSON.stringify(scope), async sub => {
      const { fixture } = await useFixture(sub)
      const { id } = await fixture.review(north, inputs)
      fixture.simulate(north, { scope })
      assert.equal((await fixture.confirm(north, { review: id, confirmed: true })).state, 'scope-changed')
      assert.deepEqual(fixture.calls(), [])
    })
  }
})

test('atomic synthetic admission refuses a moved ref between final preflight and provider entry', async t => {
  const { fixture } = await useFixture(t)
  const { id } = await fixture.review(north, inputs)
  fixture.simulate(north, { control: { moveOnDispatch: true } })
  const confirmation = { review: id, confirmed: true }
  assert.deepEqual(await fixture.confirm(north, confirmation), { state: 'scope-changed' })
  assert.deepEqual(await fixture.confirm(north, confirmation), { state: 'scope-changed' })
  assert.equal(fixture.calls().filter(call => call.operation === 'dispatch').length, 1)
  assert.deepEqual(fixture.storedAttempts(), [])
})

test('mutable-ref-only admission is unavailable; the isolated counterexample runs the moved ref', async t => {
  const { fixture } = await useFixture(t)
  const { scope } = await fixture.review(north, inputs)
  fixture.simulate(north, { scope: { admission: 'mutable-ref-only' }, control: { moveOnDispatch: true } })
  assert.deepEqual(await fixture.review(north, inputs), { state: 'ref-only-unavailable' })
  assert.deepEqual(fixture.calls(), [])
  assert.deepEqual(await fixture.refOnlyControl(north), { kind: 'accepted', id: 7301, attempt: 1 })
  const [receipt] = fixture.storedAttempts()
  assert.equal(scope.ref, receipt.ref)
  assert.equal(receipt.revision, 'f'.repeat(40))
  assert.notEqual(scope.revision, receipt.revision)
})

test('lost acknowledgement stays unknown despite an existing attempt and a newer run, including on reopen', async t => {
  const context = await useFixture(t)
  const { fixture } = context
  const { id } = await fixture.review(north, inputs)
  fixture.simulate(north, { control: { loseAcknowledgement: true } })
  assert.deepEqual(await fixture.confirm(north, { review: id, confirmed: true }), { state: 'unknown' })
  const other = await fixture.review(south, inputs)
  await fixture.confirm(south, { review: other.id, confirmed: true })
  const restarted = context.restart()
  assert.equal(restarted.storedAttempts().length, 2)
  assert.deepEqual(await restarted.reconcile(north, id), { state: 'unknown' })
  assert.deepEqual(await restarted.confirm(north, { review: id, confirmed: true }), { state: 'unknown' })
  const northCalls = restarted.calls().filter(call => call.project === north)
  assert.deepEqual(
    northCalls.map(call => call.operation),
    ['dispatch'],
  )
})

test('known exact ID can recover read-only after unavailable status; confirmed failure has its own state', async t => {
  const context = await useFixture(t)
  const { fixture } = context
  const { id } = await fixture.review(north, inputs)
  fixture.simulate(north, { control: { failReadback: true, conclusion: 'failure' } })
  assert.deepEqual(await fixture.confirm(north, { review: id, confirmed: true }), { state: 'unknown' })
  const restarted = context.restart()
  restarted.simulate(north, { control: {} })
  assert.deepEqual(await restarted.reconcile(north, id), { state: 'failed', id: 7301, attempt: 1 })
  assert.equal(restarted.calls().filter(call => call.operation === 'dispatch').length, 1)
  restarted.simulate(north, { scope: { accountId: 99 } })
  assert.deepEqual(await restarted.reconcile(north, id), { state: 'unknown' })
})

test('exact readback rejects wrong repository, head, workflow, ref, revision, environment, event and attempt', async t => {
  const { fixture } = await useFixture(t)
  const { id } = await fixture.review(north, inputs)
  await fixture.confirm(north, { review: id, confirmed: true })
  for (const mismatch of [
    { id: 4000 },
    { attempt: 2 },
    { repositoryId: 419 },
    { headRepositoryId: 419 },
    { workflowId: 472 },
    { ref: 'refs/heads/other' },
    { revision: 'b'.repeat(40) },
    { environment: 'production' },
    { event: 'push' },
    { status: 'queued' },
    { conclusion: null },
  ]) {
    fixture.simulate(north, { control: { mismatch } })
    assert.deepEqual(await fixture.reconcile(north, id), { state: 'unknown' }, JSON.stringify(mismatch))
  }
  assert.equal(fixture.calls().filter(call => call.operation === 'dispatch').length, 1)
})
