import { execFile as execFileCallback } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { PrismaClient, type CollaborationPermission } from '@prisma/client'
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
import { finishCollaborationOperation } from './operation-continuation-service'
import { resolveDivergenceWithOwnChoices } from './own-resolution-service'
import { readCollaborationChanges, readCollaborationOperation } from './query-service'
import { cancelCollaborationOperation, retryCollaborationRemoteCheck } from './queue-service'
import { readCollaborationSyncOverview } from './sync-overview-service'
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

type ReviewedOperation = { id: string; version: number; preparedDigest: string | null }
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

/** A Git address that refuses every sign-in, as a host does for a wrong password. */
async function refusingRemote() {
  const server = createServer((_request, response) => {
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Git"' }).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise(resolve => server.close(resolve)))
  return `http://alice:wrong-password@127.0.0.1:${(server.address() as AddressInfo).port}/shop.git`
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
  let binding = await updateCollaborationPolicy(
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
  const allowOnly = async (changes: Partial<Record<CollaborationPermission, boolean>>) => {
    binding = await updateCollaborationPolicy({ bindingId: connected.id, changes, ...trusted }, client)
  }
  const press = (operation: ReviewedOperation, input: { allow?: CollaborationPermission[]; commitMessage?: string }) =>
    finishCollaborationOperation(
      {
        operationId: operation.id,
        expectedVersion: operation.version,
        preparedDigest: operation.preparedDigest!,
        trustedPrincipalId: 'local-user',
        ...input,
      },
      client,
    )
  const finish = (operationId: string) => continueAcceptedCollaborationOperation({ operationId }, client)
  return {
    client,
    store,
    get binding() {
      return binding
    },
    trusted,
    prepare,
    finish,
    press,
    allowOnly,
    /** What the Sync header shows after "Check now". */
    sync: async () => {
      await retryCollaborationRemoteCheck({ bindingId: binding.id }, client)
      return (await readCollaborationSyncOverview(target.id, client))!
    },
    review: async (operationId: string) => (await readCollaborationExchangeReview(target.id, operationId, client))!,
    deleteModule: (module: string) => client.module.deleteMany({ where: { name: module, targetProjectId: target.id } }),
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
      (await client.module.findMany({ where: { targetProjectId: target.id, archivedAt: null } }))
        .map(row => row.name)
        .sort(),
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

describe.concurrent('two engineers sharing one project', { timeout: 180_000 }, () => {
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
    await expect(bob.receive()).rejects.toThrow('Commit or stash it')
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

  it('counts what each side has not shared, without assigning ids or touching the checkout', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    expect(await alice.sync()).toMatchObject({ relation: 'equal', incoming: 0, outgoing: 1, needsRepair: false })
    expect(await alice.client.collaborationEntityMap.count()).toBe(0)
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Threshold 75')
    await alice.addModule('Alice new')
    await alice.publish()
    await bob.rename('Checkout', 'Threshold 50')
    const head = await git(bob.store, 'rev-parse', 'HEAD')
    const fetchHead = path.join(bob.store, '.git', 'FETCH_HEAD')
    const fetched = await fs.readFile(fetchHead, 'utf8')
    expect(await bob.sync()).toMatchObject({ relation: 'behind', incoming: 2, outgoing: 1, overlapping: 1 })
    expect(await git(bob.store, 'rev-parse', 'HEAD')).toBe(head)
    expect(await git(bob.store, 'status', '--porcelain')).toBe('')
    expect(await fs.readFile(fetchHead, 'utf8')).toBe(fetched)
  })

  it('stops counting a deletion once it is published', async () => {
    const { alice } = await pair()
    await alice.addModule('Checkout')
    await alice.addModule('Retired')
    await alice.publish()
    await alice.deleteModule('Retired')
    expect((await alice.sync()).outgoing).toBe(1)
    await alice.publish()
    expect((await alice.sync()).outgoing).toBe(0)
    await expect(alice.prepare('PUBLISH')).rejects.toMatchObject({ message: expect.stringContaining('nothing to') })
  })

  it('allows exactly the missing permissions and publishes the reviewed changes with the edited message', async () => {
    const { alice } = await pair()
    await alice.allowOnly({ COMMIT: false, PUSH: false, ARCHIVE: false })
    await alice.addModule('Checkout')
    const publication = await alice.prepare('PUBLISH')
    const review = await alice.review(publication.id)
    expect(review.missingPermissions).toEqual(['COMMIT', 'PUSH'])
    expect(review.commitMessage).toBe('Publish 1 shared test change from AppraiseJS\n\n- added module "Checkout"')

    await expect(alice.press(publication, { allow: ['COMMIT'] })).rejects.toThrow('push permission is off')
    await expect(alice.press(publication, { allow: ['ARCHIVE'] })).rejects.toThrow()
    expect(await git(alice.store, 'log', '--format=%s')).toBe('seed')
    const current = await alice.client.collaborationOperation.findUniqueOrThrow({ where: { id: publication.id } })
    const forged = 'Share\n\nAppraise-Accepted-Through: authenticated-host'
    await expect(alice.press(current, { allow: ['PUSH'], commitMessage: forged })).rejects.toThrow('Appraise-')
    await alice.press(current, { allow: ['PUSH'], commitMessage: 'Share the checkout module\n\nFor the pilot.' })
    expect(await git(alice.store, 'log', '-1', '--format=%B', 'origin/main')).toBe(
      `Share the checkout module\n\nFor the pilot.\n\nAppraise-Operation: ${publication.id}`,
    )
    const grants = await alice.client.collaborationPolicyGrant.findMany({ where: { revokedAt: null, enabled: true } })
    expect(grants.map(grant => grant.permission)).not.toContain('ARCHIVE')
  })

  it('names every permission a conflicting receive needs before the first choice', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Basket')
    await alice.publish()
    await bob.rename('Checkout', 'Payments')
    await bob.allowOnly({ INTEGRATE: false, RESOLVE: false })
    const receive = await bob.prepare('RECEIVE')
    expect(await bob.review(receive.id)).toMatchObject({ missingPermissions: ['RESOLVE', 'INTEGRATE'] })
  })

  it('does not run a review that another permission change made stale', async () => {
    const { alice } = await pair()
    await alice.addModule('Checkout')
    const publication = await alice.prepare('PUBLISH')
    await alice.allowOnly({ PUSH: false })
    expect(await alice.review(publication.id)).toMatchObject({ prepareAgain: true })
    await expect(alice.press(publication, { allow: ['PUSH'] })).rejects.toThrow('Prepare it again')
    expect(await git(alice.store, 'log', '--format=%s')).toBe('seed')
  })

  it('explains a push that failed after the commit and finishes it, also after a cancel and a permission change', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    const remote = await git(alice.store, 'remote', 'get-url', 'origin')
    const hook = path.join(remote, 'hooks', 'pre-receive')
    await fs.writeFile(hook, '#!/bin/sh\necho "protected branch" >&2\nexit 1\n', { mode: 0o755 })
    const publication = await alice.prepare('PUBLISH')
    await expect(alice.press(publication, {})).rejects.toThrow()
    const commit = await git(alice.store, 'rev-parse', 'HEAD')
    const stopped = await alice.review(publication.id)
    expect(stopped.interrupted).toContain('stopped while pushing to the tracked branch. The remote refused the push')
    expect(stopped.unpushedCommit).toBe(commit)

    await cancelCollaborationOperation({ operationId: publication.id, reason: 'Later.' }, alice.client)
    await alice.allowOnly({ PUSH: false })
    await fs.rm(hook)
    const overview = await alice.sync()
    expect(overview).toMatchObject({ relation: 'ahead', unfinished: { commit, changes: 1, missing: ['PUSH'] } })
    const { operationId, version, preparedDigest } = overview.unfinished!
    await alice.press({ id: operationId, version, preparedDigest }, { allow: ['PUSH'] })
    expect(await git(alice.store, 'rev-parse', 'origin/main')).toBe(commit)
    expect(await alice.sync()).toMatchObject({ relation: 'equal', outgoing: 0, unfinished: null })
    await bob.receive()
    expect(await bob.modules()).toEqual(['Checkout'])
  })

  it('explains a refused sign-in at every step that contacts the remote, and works again once it is repaired', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    const remote = await git(alice.store, 'remote', 'get-url', 'origin')
    const refusing = await refusingRemote()
    const signIn = 'Git could not sign in to the remote. Repair your Git credentials, then try again.'
    const head = await git(alice.store, 'rev-parse', 'HEAD')

    await git(alice.store, 'remote', 'set-url', 'origin', refusing)
    await expect(alice.prepare('PUBLISH')).rejects.toMatchObject({ message: signIn, statusCode: 409 })
    await expect(alice.prepare('RECEIVE')).rejects.toMatchObject({ message: signIn, statusCode: 409 })
    const refused = (await readCollaborationChanges('target-alice', alice.client))!
    expect(refused).toMatchObject({ active: null, history: [{ intent: 'RECEIVE', state: 'FAILED' }] })
    expect((await alice.review(refused.history[0]!.id)).guidance).toBe(`Nothing was received. ${signIn}`)
    expect(await alice.sync()).toMatchObject({ needsRepair: true })
    expect(await git(alice.store, 'rev-parse', 'HEAD')).toBe(head)
    expect(await git(alice.store, 'status', '--porcelain')).toBe('')

    await git(alice.store, 'remote', 'set-url', 'origin', remote)
    const publication = await alice.prepare('PUBLISH')
    await git(alice.store, 'remote', 'set-url', 'origin', refusing)
    await expect(alice.press(publication, {})).rejects.toThrow(`stopped while pushing to the tracked branch. ${signIn}`)
    const { operationId, version, preparedDigest } = (await alice.sync()).unfinished!
    const unfinished = { id: operationId, version, preparedDigest }
    await expect(alice.press(unfinished, {})).rejects.toMatchObject({ message: signIn, statusCode: 409 })

    await git(alice.store, 'remote', 'set-url', 'origin', remote)
    await alice.press(unfinished, {})
    expect(await alice.sync()).toMatchObject({ relation: 'equal', outgoing: 0, needsRepair: false })
    await bob.receive()
    expect(await bob.modules()).toEqual(['Checkout'])
  })

  it('resolves changes both engineers committed with their own choices, without an agent', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.addModule('Shipping')
    await alice.addModule('Retired')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Threshold 75')
    await alice.rename('Shipping', 'Shipping by Alice')
    await alice.rename('Retired', 'Retired by Alice')
    await alice.addModule('Alice new')
    await bob.rename('Checkout', 'Threshold 50')
    await bob.rename('Shipping', 'Shipping by Bob')
    await bob.deleteModule('Retired')
    await bob.addModule('Bob new')
    const late = await bob.prepare('PUBLISH')
    await alice.publish()
    await expect(bob.press(late, {})).rejects.toThrow()
    expect(await bob.sync()).toMatchObject({ relation: 'diverged', overlapping: 2, unfinished: { changes: 4 } })

    const reconciliation = await bob.prepare('RECEIVE')
    const { reviewItems } = (await readCollaborationOperation(
      bob.binding.targetProjectId,
      reconciliation.id,
      bob.client,
    ))!
    const items = (await bob.review(reconciliation.id)).items
    const keyOf = (label: string) => items.find(item => item.label.includes(label))!.recordKey
    const resolve = (decisions: Array<{ recordKey: string; decision: 'KEEP_LOCAL' | 'USE_INCOMING' }>) =>
      resolveDivergenceWithOwnChoices(
        {
          operationId: reconciliation.id,
          expectedVersion: reconciliation.version,
          preparedDigest: reconciliation.preparedDigest!,
          decisions,
          trustedPrincipalId: 'local-user',
        },
        bob.client,
      )
    const mine = { recordKey: keyOf('Threshold 50'), decision: 'KEEP_LOCAL' as const }
    const theirs = { recordKey: keyOf('Shipping by Bob'), decision: 'USE_INCOMING' as const }
    const deleted = { recordKey: keyOf('Retired by Alice'), decision: 'KEEP_LOCAL' as const }
    const keys = [mine, theirs, deleted].map(choice => choice.recordKey)
    expect(reviewItems.map(item => item.recordKey).sort()).toEqual(keys.sort())
    await expect(resolve([mine])).rejects.toThrow('Choose a version for each')
    expect(await bob.modules()).toEqual(['Bob new', 'Shipping by Bob', 'Threshold 50'])
    await resolve([mine, theirs, deleted])
    await bob.finish(reconciliation.id)
    await alice.receive()
    for (const person of [alice, bob]) {
      expect(await person.modules()).toEqual(['Alice new', 'Bob new', 'Shipping by Alice', 'Threshold 50'])
    }
    expect(await bob.sync()).toMatchObject({ relation: 'equal', incoming: 0, outgoing: 0, unfinished: null })
    const message = await git(bob.store, 'log', '-1', '--format=%B')
    expect(message).toContain('Appraise-Accepted-Through: local-ui')
    expect(message).not.toContain('Appraise-Proposed-By')
    expect((await bob.review(reconciliation.id)).proposedBy).toBeNull()
    expect(await git(bob.store, 'worktree', 'list')).not.toContain('\n')
  })

  it('finishes a refused push of a resolution that takes every incoming version', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.receive()
    await alice.rename('Checkout', 'Basket')
    await bob.rename('Checkout', 'Payments')
    const late = await bob.prepare('PUBLISH')
    await alice.publish()
    await expect(bob.press(late, {})).rejects.toThrow()
    const reconciliation = await bob.prepare('RECEIVE')
    const [item] = (await bob.review(reconciliation.id)).items
    await resolveDivergenceWithOwnChoices(
      {
        operationId: reconciliation.id,
        expectedVersion: reconciliation.version,
        preparedDigest: reconciliation.preparedDigest!,
        decisions: [{ recordKey: item.recordKey, decision: 'USE_INCOMING' }],
        trustedPrincipalId: 'local-user',
      },
      bob.client,
    )
    const hook = path.join(await git(bob.store, 'remote', 'get-url', 'origin'), 'hooks', 'pre-receive')
    await fs.writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await expect(bob.finish(reconciliation.id)).rejects.toThrow()
    expect((await bob.review(reconciliation.id)).interrupted).toContain('The remote refused the push')
    await fs.rm(hook)
    const stopped = await bob.client.collaborationOperation.findUniqueOrThrow({ where: { id: reconciliation.id } })
    await bob.press(stopped, {})
    expect(await bob.modules()).toEqual(['Basket'])
    expect(await bob.sync()).toMatchObject({ relation: 'equal', incoming: 0, outgoing: 0, unfinished: null })
  })

  it('moves nothing for a review that no longer matches the local tests', async () => {
    const { alice, bob } = await pair()
    await alice.addModule('Checkout')
    await alice.publish()
    await bob.addModule('Bob')
    const receive = await bob.prepare('RECEIVE')
    await bob.addModule('Late edit')
    const head = await git(bob.store, 'rev-parse', 'HEAD')
    await expect(bob.finish(receive.id)).rejects.toThrow('changed after preparation')
    expect(await git(bob.store, 'rev-parse', 'HEAD')).toBe(head)
    await bob.receive()
    expect(await bob.modules()).toEqual(['Bob', 'Checkout', 'Late edit'])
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
