import { execFile as execFileCallback } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { PrismaClient } from '@prisma/client'
import { afterAll, describe, expect, it } from 'vitest'

import { reserveSharedResourceInsert } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

import { connectCollaboration, updateCollaborationPolicy } from './binding-service'
import { decideDivergentCollaborationProposal } from './divergent-reconciliation-service'
import { mapCollaborationEnvironment } from './environment-mapping-service'
import { readCollaborationExchangeReview } from './exchange-review-service'
import {
  continueAcceptedCollaborationOperation,
  decideCollaborationOperation,
  prepareCollaborationOperation,
} from './operation-service'
import { readCollaborationOperation } from './query-service'
import {
  completeCollaborationWork,
  createCollaborationHandoffTicket,
  getSanitizedCollaborationAssignment,
  recordCollaborationDirection,
  redeemCollaborationHandoffTicket,
} from './worker-service'

const execFile = promisify(execFileCallback)
const cleanups: Array<() => Promise<unknown>> = []

afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function git(cwd: string, ...args: string[]) {
  return (await execFile('git', ['-C', cwd, ...args])).stdout.trim()
}

type Engineer = Awaited<ReturnType<typeof engineer>>

async function sharedRepository() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-two-engineers-'))
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }))
  const remote = path.join(root, 'remote.git')
  const seed = path.join(root, 'seed')
  await execFile('git', ['init', '--bare', '--initial-branch=main', remote])
  await execFile('git', ['init', '--initial-branch=main', seed])
  await git(seed, 'config', 'user.email', 'seed@example.test')
  await git(seed, 'config', 'user.name', 'Seed')
  await fs.writeFile(path.join(seed, 'README.md'), 'shop\n')
  await git(seed, 'add', 'README.md')
  await git(seed, 'commit', '-m', 'seed')
  await git(seed, 'push', remote, 'main')
  return { root, remote }
}

/** Each engineer has their own clone, Git identity, database and collaboration binding. */
async function engineer(shared: Awaited<ReturnType<typeof sharedRepository>>, name: string) {
  const store = path.join(shared.root, name)
  await execFile('git', ['clone', shared.remote, store])
  await git(store, 'config', 'user.email', `${name}@example.test`)
  await git(store, 'config', 'user.name', name)
  const databasePath = path.join(shared.root, `${name}.db`)
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  cleanups.push(() => client.$disconnect())
  const target = await createTargetProjectFixture(client, {
    id: `target-${name}`,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `path:${store}`,
    canonicalPath: store,
    displayName: 'Shop',
    fingerprint: `sha256:${'a'.repeat(64)}`,
  })
  const trusted = { trustedPrincipalId: 'local-user', provenance: 'local-ui' as const }
  const connected = await connectCollaboration(
    { targetProjectId: target.id, repositoryRoot: store, trackedBranch: 'main', ...trusted },
    client,
  )
  const binding = await updateCollaborationPolicy(
    { bindingId: connected.id, changes: { INTEGRATE: true, COMMIT: true, PUSH: true, RESOLVE: true }, ...trusted },
    client,
  )
  let requests = 0
  const prepare = (intent: 'RECEIVE' | 'PUBLISH') =>
    prepareCollaborationOperation(
      {
        bindingId: binding.id,
        intent,
        idempotencyKey: `${name}-${++requests}`,
        expectedPolicyVersion: binding.policyVersion,
      },
      client,
    )
  const finish = (operationId: string) => continueAcceptedCollaborationOperation({ operationId }, client)
  return {
    client,
    store,
    binding,
    trusted,
    prepare,
    finish,
    publish: async () => finish((await prepare('PUBLISH')).id),
    receive: async () => finish((await prepare('RECEIVE')).id),
    addModule: (module: string) =>
      client.$transaction(async transaction => {
        const id = randomUUID()
        await reserveSharedResourceInsert(transaction, target.id, { kind: 'MODULE', resourceId: id })
        await transaction.module.create({ data: { id, name: module, targetProjectId: target.id } })
      }),
    addSuite: (suite: string) =>
      client.$transaction(async transaction => {
        const [id, moduleId] = [randomUUID(), randomUUID()]
        await reserveSharedResourceInsert(transaction, target.id, { kind: 'MODULE', resourceId: moduleId })
        await reserveSharedResourceInsert(transaction, target.id, { kind: 'TEST_SUITE', resourceId: id })
        await transaction.module.create({ data: { id: moduleId, name: suite, targetProjectId: target.id } })
        await transaction.testSuite.create({ data: { id, name: suite, moduleId, targetProjectId: target.id } })
      }),
    addTest: (suite: string, title: string) =>
      client.$transaction(async transaction => {
        const id = randomUUID()
        await reserveSharedResourceInsert(transaction, target.id, { kind: 'TEST_CASE', resourceId: id })
        const { id: suiteId } = await transaction.testSuite.findFirstOrThrow({ where: { name: suite } })
        await transaction.testCase.create({
          data: { id, title, description: '', targetProjectId: target.id, TestSuite: { connect: { id: suiteId } } },
        })
      }),
    suiteTests: async (suite: string) => {
      const row = await client.testSuite.findFirstOrThrow({ where: { name: suite }, include: { testCases: true } })
      return row.testCases.map(test => test.title).sort()
    },
    rename: (from: string, to: string) =>
      client.module.updateMany({ where: { name: from, targetProjectId: target.id }, data: { name: to } }),
    modules: async () =>
      (await client.module.findMany({ where: { targetProjectId: target.id } })).map(row => row.name).sort(),
  }
}

async function publishedModules(person: Engineer) {
  const directory = path.join(person.store, 'appraise', 'collaboration', 'modules')
  const files = await fs.readdir(directory)
  const records = await Promise.all(
    files.map(async file => JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'))),
  )
  return records.map(record => record.payload.name as string).sort()
}

async function pair() {
  const shared = await sharedRepository()
  return { alice: await engineer(shared, 'alice'), bob: await engineer(shared, 'bob') }
}

describe.concurrent('two engineers sharing one project', { timeout: 60_000 }, () => {
  it('lets a second engineer who already connected join the published project', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    expect(await bob.modules()).toEqual(['Checkout'])
  })

  it('does not ask the publisher to review records they just published', async () => {
    const { alice } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    const receive = await alice.prepare('RECEIVE')
    expect(receive.state).toBe('READY')
  })

  it('keeps an unpublished edit through repeated receives and then publishes it', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Checkout by Alice')
    await bob.addModule('Bob one')
    await bob.publish()
    await alice.receive()
    await bob.addModule('Bob two')
    await bob.publish()
    await alice.receive()
    expect(await alice.modules()).toEqual(['Bob one', 'Bob two', 'Checkout by Alice'])
    await alice.publish()
    await bob.receive()
    expect(await bob.modules()).toEqual(['Bob one', 'Bob two', 'Checkout by Alice'])
  })

  it('asks once about a two-sided edit and never re-applies the declined version', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Threshold 75')
    await alice.publish()
    await bob.rename('Checkout', 'Threshold 50 inclusive')
    const conflict = await bob.prepare('RECEIVE')
    expect(conflict.state).toBe('WAITING_FOR_DECISION')
    const prepared = JSON.parse(conflict.preparedJson!) as { prepared: Array<{ recordKey: string }> }
    await decideCollaborationOperation(
      {
        operationId: conflict.id,
        expectedVersion: conflict.version,
        preparedDigest: conflict.preparedDigest!,
        decisions: [{ recordKey: prepared.prepared[0]!.recordKey, decision: 'KEEP_LOCAL' }],
        ...bob.trusted,
      },
      bob.client,
    )
    await bob.finish(conflict.id)
    await bob.receive()
    expect(await bob.modules()).toEqual(['Threshold 50 inclusive'])
  })

  it('refuses to publish over shared changes that were pulled with Git but not received', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.addModule('Alice second')
    await alice.publish()
    await git(bob.store, 'pull', '--ff-only')
    await bob.addModule('Bob')
    await expect(bob.publish()).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('have not received'),
    })
    expect(await publishedModules(bob)).toEqual(['Alice second', 'Checkout'])
    await bob.receive()
    await bob.publish()
    expect(await publishedModules(bob)).toEqual(['Alice second', 'Bob', 'Checkout'])
  })

  it('refuses to publish while the tracked branch has newer commits', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    const head = await git(bob.store, 'rev-parse', 'HEAD')
    await bob.addModule('Bob')
    await expect(bob.prepare('PUBLISH')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await git(bob.store, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('receives beside the untracked project marker but not beside other uncommitted work', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await fs.mkdir(path.join(bob.store, '.appraisejs'))
    await fs.writeFile(path.join(bob.store, '.appraisejs', 'project.json'), '{}')
    await bob.receive()
    await alice.addModule('Second')
    await alice.publish()
    await fs.writeFile(path.join(bob.store, 'notes.txt'), 'draft')
    await expect(bob.receive()).rejects.toThrow('clean index and worktree')
    expect(await fs.readFile(path.join(bob.store, 'notes.txt'), 'utf8')).toBe('draft')
  })

  it('matches each shared environment to a local one and keeps its shared name', async () => {
    const { alice, bob } = await pair()
    const environment = (person: Engineer, name: string) =>
      person.client.environment.create({
        data: { name, baseUrl: 'http://127.0.0.1:4200', targetProjectId: person.binding.targetProjectId },
      })
    await environment(alice, 'Staging')
    await alice.publish()
    const bobs = await environment(bob, 'Bob staging')
    const receive = await bob.prepare('RECEIVE')
    await expect(bob.finish(receive.id)).rejects.toMatchObject({ message: expect.stringContaining('mapping') })
    const { incoming } = JSON.parse(receive.preparedJson!) as { incoming: Array<{ portableId: string }> }
    await mapCollaborationEnvironment(
      {
        bindingId: bob.binding.id,
        portableId: incoming[0]!.portableId,
        localEnvironmentId: bobs.id,
        expectedScopeVersion: bobs.scopeVersion,
      },
      bob.client,
    )
    await bob.receive()
    await bob.addModule('Checkout')
    await bob.publish()
    await alice.receive()
    expect(await alice.client.environment.findMany({ select: { name: true } })).toEqual([{ name: 'Staging' }])
    expect(await alice.modules()).toEqual(['Checkout'])
    const shared = path.join(alice.store, 'appraise', 'collaboration', 'environment-references')
    const [file, ...others] = await fs.readdir(shared)
    expect(others).toEqual([])
    expect(JSON.parse(await fs.readFile(path.join(shared, file!), 'utf8')).payload.name).toBe('Staging')
  })

  it('gives an agent both sides and the direction, and applies only the accepted resolution', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Threshold 75')
    await alice.addModule('Alice new')
    await bob.rename('Checkout', 'Threshold 50 inclusive')
    await bob.addModule('Bob new')
    const late = await bob.prepare('PUBLISH')
    await alice.publish()
    await expect(bob.finish(late.id)).rejects.toThrow()

    const operation = await bob.prepare('RECEIVE')
    expect(operation).toMatchObject({ intent: 'RECONCILE', state: 'QUEUED' })
    const projectId = bob.binding.targetProjectId
    const direction = 'The threshold is $75. Keep both new modules.'
    const scope = { bindingId: bob.binding.id, operationId: operation.id }
    await recordCollaborationDirection({ ...scope, direction }, bob.client)
    const review = (await readCollaborationExchangeReview(projectId, operation.id, bob.client))!
    expect(review.items.map(item => [item.label, item.changedBy]).sort()).toEqual([
      ['module "Alice new"', 'Only the tracked branch changed this'],
      ['module "Bob new"', 'Only you changed this'],
      ['module "Threshold 50 inclusive"', 'Changed on both sides'],
    ])
    expect(review.commits[0]).toMatchObject({ recordedAuthor: 'alice' })

    const assignment = await getSanitizedCollaborationAssignment(scope, bob.client)
    expect(assignment.direction).toBe(direction)
    const { token } = await createCollaborationHandoffTicket({ ...scope, scope: { assignment } }, bob.client)
    const { worker, work } = await redeemCollaborationHandoffTicket({ token, redeemedBy: 'test-agent' }, bob.client)
    const propose = (records: unknown[]) =>
      completeCollaborationWork({ ...worker, ...work, ...scope, proposal: { records } }, bob.client)
    await expect(propose(assignment.records)).rejects.toMatchObject({
      message: expect.stringContaining('leaves out module "Bob new"'),
    })
    const incomingKeys = new Set(assignment.records.map(record => record.portableId))
    const mine = assignment.localRecords.filter(record => !incomingKeys.has(record.portableId))
    const proposed = await propose([...assignment.records, ...mine])

    expect(await bob.modules()).toEqual(['Bob new', 'Threshold 50 inclusive'])
    const proposal = (await readCollaborationExchangeReview(projectId, operation.id, bob.client))!
    expect(proposal.proposedBy?.agent).toBe('test-agent')
    expect(proposal.decision).toBeNull()
    const reviewDigest = (await readCollaborationOperation(projectId, operation.id, bob.client))!.proposal!.digest
    await decideDivergentCollaborationProposal(
      {
        operationId: operation.id,
        expectedVersion: proposed.version,
        preparedDigest: proposed.preparedDigest!,
        reviewDigest,
        decision: 'ACCEPT',
        ...bob.trusted,
      },
      bob.client,
    )
    await bob.finish(operation.id)
    await alice.receive()
    for (const person of [alice, bob]) expect(await person.modules()).toEqual(['Alice new', 'Bob new', 'Threshold 75'])
    expect(await git(bob.store, 'log', '-1', '--format=%an%n%b')).toMatch(/^bob\n[^]*Appraise-Proposed-By: agent/)
  })

  it('combines tests both engineers added to the same suite without asking or losing one', async () => {
    const { alice, bob } = await pair()
    await alice.addSuite('Shipping')
    await alice.addTest('Shipping', 'Order of $50')
    await alice.publish()
    await bob.receive()
    await bob.addTest('Shipping', 'Order of $10')
    await alice.addModule('Unrelated')
    await alice.publish()
    await bob.receive()
    expect(await bob.suiteTests('Shipping')).toEqual(['Order of $10', 'Order of $50'])

    await alice.addTest('Shipping', 'Order of $100')
    await alice.publish()
    const receive = await bob.prepare('RECEIVE')
    expect(receive.state).toBe('READY')
    await bob.finish(receive.id)
    await bob.publish()
    await alice.receive()
    for (const person of [alice, bob]) {
      expect(await person.suiteTests('Shipping')).toEqual(['Order of $10', 'Order of $100', 'Order of $50'])
    }
  })

  it('stops changing existing test assets once the project has a Journey', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Threshold 75')
    await alice.publish()
    await bob.client.qualityJourney.create({
      data: {
        id: 'first-journey',
        targetProjectId: bob.binding.targetProjectId,
        rootIdempotencyKey: 'first-journey',
        rootRequestHash: 'first-journey',
        activeCycleId: 'first-cycle',
        activeRevisionIdsJson: '{}',
        stateHash: 'first-journey',
      },
    })
    await expect(bob.receive()).rejects.toMatchObject({ message: expect.stringContaining('assets are locked') })
    expect(await bob.modules()).toEqual(['Checkout'])
  })

  it('commits nothing when a later step of the publication is not permitted', async () => {
    const { alice } = await pair()
    await alice.addModule('Checkout')
    const { policyVersion } = await updateCollaborationPolicy(
      { bindingId: alice.binding.id, changes: { PUSH: false }, ...alice.trusted },
      alice.client,
    )
    const publication = await prepareCollaborationOperation(
      {
        bindingId: alice.binding.id,
        intent: 'PUBLISH',
        idempotencyKey: 'no-push',
        expectedPolicyVersion: policyVersion,
      },
      alice.client,
    )
    await expect(alice.finish(publication.id)).rejects.toMatchObject({
      message: expect.stringContaining('The push permission is off.'),
    })
    expect(await git(alice.store, 'log', '--format=%s')).toBe('seed')
    expect(await git(alice.store, 'status', '--porcelain')).toBe('')
  })

  it('explains an item both engineers created separately', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.addModule('Checkout')
    await expect(bob.receive()).rejects.toMatchObject({
      message: expect.stringContaining('each created: module "Checkout"'),
    })
  })
})
