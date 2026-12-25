import { execFile as execFileCallback } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { PrismaClient } from '@prisma/client'
import { afterEach, describe, expect, it } from 'vitest'

import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import {
  buildCollaborationSnapshotFiles,
  collaborationHash,
  inspectRepository,
  managedDivergentWorktreePath,
  readCollaborationSnapshot,
  type CollaborationRecord,
} from '@/lib/repository-collaboration'

import { connectCollaboration, updateCollaborationPolicy } from './binding-service'
import { completeCollaborationFixtureCoverage } from './collaboration-coverage.test-fixture'
import {
  assertDivergentCollaborationReadyForIntegration,
  cleanupRejectedDivergentCollaborationWorktree,
  decideDivergentCollaborationProposal,
  prepareDivergentCollaborationReconciliation,
  proposeDivergentCollaborationReconciliation,
} from './divergent-reconciliation-service'
import {
  continueAcceptedCollaborationOperation,
  decideCollaborationOperation,
  executeCollaborationOperation,
  prepareCollaborationOperation,
  recoverCollaborationOperationFilesystem,
} from './operation-service'
import { acquireCollaborationGitMutationLock, releaseCollaborationGitMutationLock } from './git-mutation-lock-service'
import { runCollaborationSchedulerTick } from './queue-service'

const workspaces: string[] = []
const execFile = promisify(execFileCallback)

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => fs.rm(workspace, { recursive: true, force: true })))
})

function moduleRecord(portableId: string, name: string): CollaborationRecord {
  return {
    format: 'appraise.repository-collaboration/v1',
    portableProjectId: 'portable-project',
    portableId,
    version: 1,
    archived: false,
    kind: 'module',
    payload: { name, parentPortableId: null },
  }
}

async function git(repositoryRoot: string, ...args: string[]) {
  const result = await execFile('git', ['-C', repositoryRoot, ...args], { maxBuffer: 1024 * 1024 })
  return result.stdout.trim()
}

async function writeSnapshot(repositoryRoot: string, records: CollaborationRecord[]) {
  const snapshot = buildCollaborationSnapshotFiles(records, 'portable-project')
  await Promise.all(
    [...snapshot.files].map(async ([relativePath, content]) => {
      const destination = path.join(repositoryRoot, 'appraise', 'collaboration', relativePath)
      await fs.mkdir(path.dirname(destination), { recursive: true })
      await fs.writeFile(destination, content)
    }),
  )
  return snapshot
}

async function commitSnapshot(repositoryRoot: string, message: string) {
  await git(repositoryRoot, 'add', 'appraise/collaboration')
  await git(repositoryRoot, 'commit', '-m', message)
  return git(repositoryRoot, 'rev-parse', 'HEAD')
}

async function executeNext(
  client: PrismaClient,
  operation: { id: string; version: number; preparedDigest: string | null; idempotencyKey: string },
) {
  return executeCollaborationOperation(
    {
      operationId: operation.id,
      expectedVersion: operation.version,
      preparedDigest: operation.preparedDigest!,
      idempotencyKey: operation.idempotencyKey,
    },
    client,
  )
}

async function fixture(options: { git?: boolean } = {}) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-collaboration-operation-'))
  workspaces.push(workspace)
  if (options.git) {
    const remote = path.join(workspace, 'remote.git')
    await execFile('git', ['init', '--initial-branch=appraise-0.5', workspace])
    await git(workspace, 'config', 'user.email', 'collaboration@example.test')
    await git(workspace, 'config', 'user.name', 'Collaboration Test')
    await fs.writeFile(path.join(workspace, 'README.md'), 'fixture\n')
    await git(workspace, 'add', 'README.md')
    await git(workspace, 'commit', '-m', 'initial fixture')
    await execFile('git', ['init', '--bare', '--initial-branch=appraise-0.5', remote])
    await git(workspace, 'remote', 'add', 'origin', remote)
  } else {
    await fs.mkdir(path.join(workspace, '.git'))
  }
  const databasePath = path.join(workspace, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  const target = await createTargetProjectFixture(client, {
    id: `target-${path.basename(workspace)}`,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `path:${workspace}`,
    canonicalPath: workspace,
    displayName: 'Operation fixture',
    fingerprint: `sha256:${'a'.repeat(64)}`,
  })
  const binding = await connectCollaboration(
    {
      targetProjectId: target.id,
      repositoryRoot: workspace,
      trackedBranch: 'appraise-0.5',
      portableProjectId: 'portable-project',
      trustedPrincipalId: 'local-user',
      provenance: 'authenticated-host',
    },
    client,
  )
  const policy = await updateCollaborationPolicy(
    {
      bindingId: binding.id,
      changes: { INTEGRATE: true, RESOLVE: true, COMMIT: true },
      trustedPrincipalId: 'local-user',
      provenance: 'authenticated-host',
    },
    client,
  )
  return { client, binding: policy, target }
}

async function prepareReceive(
  client: PrismaClient,
  binding: { id: string; policyVersion: number },
  idempotencyKey: string,
  records: CollaborationRecord[],
) {
  return prepareCollaborationOperation(
    {
      bindingId: binding.id,
      intent: 'RECEIVE',
      idempotencyKey,
      expectedPolicyVersion: binding.policyVersion,
      incomingRecords: records,
    },
    client,
  )
}

describe('durable collaboration operations', () => {
  it('recovers a committed divergent rejection after interruption and defers safely behind another mutation lease', async () => {
    const { client, binding } = await fixture({ git: true })
    const repositoryRoot = (await client.collaborationBinding.findUniqueOrThrow({ where: { id: binding.id } }))
      .repositoryRoot
    const remote = path.join(repositoryRoot, 'remote.git')
    const incomingRoot = path.join(path.dirname(repositoryRoot), `incoming-${path.basename(repositoryRoot)}`)
    workspaces.push(incomingRoot)
    try {
      const baseline = [moduleRecord('base', 'Base')]
      await writeSnapshot(repositoryRoot, baseline)
      await commitSnapshot(repositoryRoot, 'baseline snapshot')
      await git(repositoryRoot, 'push', 'origin', 'appraise-0.5')
      const localRecords = [...baseline, moduleRecord('local', 'Local only')]
      await writeSnapshot(repositoryRoot, localRecords)
      const targetRevision = await commitSnapshot(repositoryRoot, 'local change')
      await execFile('git', ['clone', remote, incomingRoot])
      await git(incomingRoot, 'config', 'user.email', 'collaboration@example.test')
      await git(incomingRoot, 'config', 'user.name', 'Collaboration Test')
      const sourceRecords = [...baseline, moduleRecord('source', 'Incoming only')]
      await writeSnapshot(incomingRoot, sourceRecords)
      const sourceRevision = await commitSnapshot(incomingRoot, 'incoming change')
      await git(incomingRoot, 'push', 'origin', 'appraise-0.5')
      await git(repositoryRoot, 'fetch', 'origin', 'appraise-0.5')

      const prepared = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'RECONCILE',
          idempotencyKey: 'rejected-interruption',
          expectedPolicyVersion: binding.policyVersion,
          incomingRecords: sourceRecords,
          sourceRevision,
          targetRevision,
        },
        client,
      )
      await prepareDivergentCollaborationReconciliation(
        { operationId: prepared.id, expectedVersion: prepared.version, preparedDigest: prepared.preparedDigest! },
        client,
      )
      const proposal = await proposeDivergentCollaborationReconciliation(
        {
          operationId: prepared.id,
          expectedVersion: prepared.version,
          preparedDigest: prepared.preparedDigest!,
          records: [...baseline, localRecords[1]!, sourceRecords[1]!],
        },
        client,
      )
      const worktreePath = managedDivergentWorktreePath(prepared.id)
      workspaces.push(worktreePath)
      // Commit the exact decision in the chat-style authority transaction,
      // then lose the response before the post-commit cleanup callback.
      const rejected = await client.$transaction(tx =>
        decideDivergentCollaborationProposal(
          {
            operationId: prepared.id,
            expectedVersion: proposal.operationVersion,
            preparedDigest: prepared.preparedDigest!,
            reviewDigest: `sha256:${proposal.review.reviewDigest}`,
            decision: 'REJECT',
            trustedPrincipalId: 'local-user',
            provenance: 'local-ui',
          },
          tx,
        ),
      )
      expect(rejected.state).toBe('CANCELLED')
      await expect(fs.stat(worktreePath)).resolves.toBeTruthy()
      const commonDirectory = (await inspectRepository(repositoryRoot)).commonDirectory
      const lease = await client.$transaction(tx =>
        acquireCollaborationGitMutationLock(tx, commonDirectory, 'other-owned-mutation'),
      )
      const deferred = await runCollaborationSchedulerTick({ observeRemote: async () => undefined }, client)
      expect(deferred.rejectedCleanups).toContainEqual({ operationId: prepared.id, outcome: 'deferred' })
      expect(await client.collaborationOperation.findUnique({ where: { id: prepared.id } })).toMatchObject({
        state: 'CANCELLED',
      })
      await client.$transaction(tx => releaseCollaborationGitMutationLock(tx, lease))

      const recovered = await runCollaborationSchedulerTick({ observeRemote: async () => undefined }, client)
      expect(recovered.rejectedCleanups).toContainEqual({ operationId: prepared.id, outcome: 'completed' })
      await expect(fs.stat(worktreePath)).rejects.toMatchObject({ code: 'ENOENT' })
      const receipt = { operationId: prepared.id, boundary: 'DIVERGENT_PROPOSAL_REJECT_CLEANUP', status: 'COMPLETED' }
      expect(await client.collaborationJournalEntry.count({ where: receipt })).toBe(1)
      expect(await cleanupRejectedDivergentCollaborationWorktree(prepared.id, client)).toMatchObject({
        status: 'REMOVED',
      })
      const replay = await runCollaborationSchedulerTick({ observeRemote: async () => undefined }, client)
      expect(replay.rejectedCleanups).toEqual([])
      expect(await client.collaborationJournalEntry.count({ where: receipt })).toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('continues every persisted authorized receive step from an accepted ready operation', async () => {
    const { client, binding, target } = await fixture()
    try {
      const prepared = await prepareReceive(client, binding, 'continue-ready-receive', [
        moduleRecord('module-one', 'One'),
      ])
      const completed = await continueAcceptedCollaborationOperation({ operationId: prepared.id }, client)
      expect(completed).toMatchObject({ id: prepared.id, state: 'COMPLETED' })
      expect(await client.module.count({ where: { targetProjectId: target.id, name: 'One' } })).toBe(1)
      expect(
        await client.collaborationOperationStep.findMany({
          where: { operationId: prepared.id },
          orderBy: { ordinal: 'asc' },
          select: { state: true },
        }),
      ).toEqual([{ state: 'COMPLETED' }, { state: 'COMPLETED' }])
    } finally {
      await client.$disconnect()
    }
  })

  it('applies a dependency-closed prepared receive atomically with before images and a receipt', async () => {
    const { client, binding, target } = await fixture()
    try {
      const prepared = await prepareReceive(client, binding, 'receive-one', [moduleRecord('module-one', 'One')])
      expect(prepared.state).toBe('READY')
      expect(prepared.preparedDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
      expect(await client.collaborationOperation.findUnique({ where: { id: prepared.id } })).toMatchObject({
        preparedDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      })
      expect(
        await client.collaborationOperationStep.findMany({
          where: { operationId: prepared.id },
          orderBy: { ordinal: 'asc' },
          select: { kind: true, requiredPermission: true },
        }),
      ).toEqual([
        { kind: 'APPLY_DATABASE', requiredPermission: 'INTEGRATE' },
        { kind: 'FINALIZE', requiredPermission: 'OBSERVE' },
      ])
      const applied = await executeCollaborationOperation(
        {
          operationId: prepared.id,
          expectedVersion: prepared.version,
          preparedDigest: prepared.preparedDigest!,
          idempotencyKey: 'receive-one',
        },
        client,
      )
      expect(applied.state).toBe('READY')
      const finalizeRequest = {
        operationId: applied.id,
        expectedVersion: applied.version,
        preparedDigest: applied.preparedDigest!,
        idempotencyKey: 'receive-one',
      }
      const completed = await executeCollaborationOperation(finalizeRequest, client)
      expect(completed.state).toBe('COMPLETED')
      // A dropped terminal response is retried with the version that started
      // FINALIZE, not the newer terminal operation version.
      await expect(executeCollaborationOperation(finalizeRequest, client)).resolves.toMatchObject({
        id: completed.id,
        version: completed.version,
        state: 'COMPLETED',
      })
      expect(
        await client.collaborationOperationStep.findFirst({
          where: { operationId: completed.id, kind: 'FINALIZE' },
          select: { requestVersion: true, completedVersion: true },
        }),
      ).toEqual({ requestVersion: finalizeRequest.expectedVersion, completedVersion: completed.version })
      expect(await client.module.count({ where: { targetProjectId: target.id, name: 'One' } })).toBe(1)
      expect(await client.collaborationBaseline.count()).toBe(1)
      expect(
        await client.collaborationJournalEntry.count({ where: { operationId: prepared.id } }),
      ).toBeGreaterThanOrEqual(3)
      expect(completed.receiptHash).toMatch(/^[a-f0-9]{64}$/)
    } finally {
      await client.$disconnect()
    }
  })

  it('rejects stale digests and idempotency-key reuse before any mutation', async () => {
    const { client, binding, target } = await fixture()
    try {
      const prepared = await prepareReceive(client, binding, 'receive-stale', [moduleRecord('module-one', 'One')])
      await expect(
        prepareReceive(client, binding, 'receive-stale', [moduleRecord('module-one', 'Changed')]),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        executeCollaborationOperation(
          {
            operationId: prepared.id,
            expectedVersion: prepared.version,
            preparedDigest: '0'.repeat(64),
            idempotencyKey: 'receive-stale',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.module.count({ where: { targetProjectId: target.id } })).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('uses the required permission stored on the next persisted step before materializing records', async () => {
    const { client, binding, target } = await fixture()
    try {
      const prepared = await prepareReceive(client, binding, 'persisted-permission', [
        moduleRecord('module-one', 'One'),
      ])
      await client.collaborationOperationStep.update({
        where: { operationId_ordinal: { operationId: prepared.id, ordinal: 0 } },
        data: { requiredPermission: 'ARCHIVE' },
      })
      await expect(executeNext(client, prepared)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      expect(await client.module.count({ where: { targetProjectId: target.id } })).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('rejects conflicting decisions for one operation record instead of persisting ambiguous resolution rows', async () => {
    const { client, binding, target } = await fixture()
    try {
      const first = await prepareReceive(client, binding, 'decision-base', [moduleRecord('module-one', 'One')])
      await executeCollaborationOperation(
        {
          operationId: first.id,
          expectedVersion: first.version,
          preparedDigest: first.preparedDigest!,
          idempotencyKey: 'decision-base',
        },
        client,
      )
      await client.module.updateMany({ where: { targetProjectId: target.id }, data: { name: 'Local edit' } })
      const conflicted = await prepareReceive(client, binding, 'decision-conflict', [
        moduleRecord('module-one', 'Incoming'),
      ])
      await expect(
        decideCollaborationOperation(
          {
            operationId: conflicted.id,
            expectedVersion: conflicted.version,
            preparedDigest: conflicted.preparedDigest!,
            decisions: [
              { recordKey: 'module:module-one', decision: 'KEEP_LOCAL' },
              { recordKey: 'module:module-one', decision: 'USE_INCOMING' },
            ],
            trustedPrincipalId: 'local-user',
            provenance: 'authenticated-host',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION' })
      expect(await client.collaborationDecision.count({ where: { operationId: conflicted.id } })).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('returns an exact decision replay unchanged and rejects a conflicting re-decision', async () => {
    const { client, binding, target } = await fixture()
    try {
      const first = await prepareReceive(client, binding, 'replay-base', [moduleRecord('module-one', 'One')])
      await executeCollaborationOperation(
        {
          operationId: first.id,
          expectedVersion: first.version,
          preparedDigest: first.preparedDigest!,
          idempotencyKey: 'replay-base',
        },
        client,
      )
      await client.module.updateMany({ where: { targetProjectId: target.id }, data: { name: 'Local edit' } })
      const conflicted = await prepareReceive(client, binding, 'replay-conflict', [
        moduleRecord('module-one', 'Incoming'),
      ])
      const input = {
        operationId: conflicted.id,
        expectedVersion: conflicted.version,
        preparedDigest: conflicted.preparedDigest!,
        decisions: [{ recordKey: 'module:module-one', decision: 'KEEP_LOCAL' as const }],
        trustedPrincipalId: 'local-user',
        provenance: 'authenticated-host' as const,
      }
      const decided = await decideCollaborationOperation(input, client)
      await expect(decideCollaborationOperation(input, client)).resolves.toMatchObject({
        id: decided.id,
        version: decided.version,
        acceptedDigest: decided.acceptedDigest,
      })
      await expect(
        decideCollaborationOperation(
          { ...input, decisions: [{ recordKey: 'module:module-one', decision: 'USE_INCOMING' }] },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.collaborationDecision.count({ where: { operationId: conflicted.id } })).toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('rejects a newer-version partial request that changes an already-recorded decision', async () => {
    const { client, binding, target } = await fixture()
    try {
      const first = await prepareReceive(client, binding, 'partial-base', [
        moduleRecord('module-one', 'One'),
        moduleRecord('module-two', 'Two'),
      ])
      await executeCollaborationOperation(
        {
          operationId: first.id,
          expectedVersion: first.version,
          preparedDigest: first.preparedDigest!,
          idempotencyKey: 'partial-base',
        },
        client,
      )
      await client.module.updateMany({ where: { targetProjectId: target.id }, data: { name: 'Local edit' } })
      const conflicted = await prepareReceive(client, binding, 'partial-conflict', [
        moduleRecord('module-one', 'Incoming one'),
        moduleRecord('module-two', 'Incoming two'),
      ])
      const partial = await decideCollaborationOperation(
        {
          operationId: conflicted.id,
          expectedVersion: conflicted.version,
          preparedDigest: conflicted.preparedDigest!,
          decisions: [{ recordKey: 'module:module-one', decision: 'KEEP_LOCAL' }],
          trustedPrincipalId: 'local-user',
          provenance: 'authenticated-host',
        },
        client,
      )
      await expect(
        decideCollaborationOperation(
          {
            operationId: partial.id,
            expectedVersion: partial.version,
            preparedDigest: partial.preparedDigest!,
            decisions: [
              { recordKey: 'module:module-one', decision: 'USE_INCOMING' },
              { recordKey: 'module:module-two', decision: 'USE_INCOMING' },
            ],
            trustedPrincipalId: 'local-user',
            provenance: 'authenticated-host',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(
        await client.collaborationDecision.findMany({
          where: { operationId: conflicted.id },
          orderBy: { recordKey: 'asc' },
          select: { recordKey: true, kind: true },
        }),
      ).toEqual([{ recordKey: 'module:module-one', kind: 'KEEP_LOCAL' }])
    } finally {
      await client.$disconnect()
    }
  })

  it('requires a durable conflict decision and rolls back a failed multi-record materialization', async () => {
    const { client, binding, target } = await fixture()
    try {
      const first = await prepareReceive(client, binding, 'first', [moduleRecord('module-one', 'One')])
      await executeCollaborationOperation(
        {
          operationId: first.id,
          expectedVersion: first.version,
          preparedDigest: first.preparedDigest!,
          idempotencyKey: 'first',
        },
        client,
      )
      await completeCollaborationFixtureCoverage(client, target.id, ['MODULE'])
      await client.module.updateMany({ where: { targetProjectId: target.id }, data: { name: 'Local edit' } })
      const conflicted = await prepareReceive(client, binding, 'conflicted', [
        moduleRecord('module-one', 'Incoming edit'),
      ])
      expect(conflicted.state).toBe('WAITING_FOR_DECISION')
      const decided = await decideCollaborationOperation(
        {
          operationId: conflicted.id,
          expectedVersion: conflicted.version,
          preparedDigest: conflicted.preparedDigest!,
          decisions: [{ recordKey: 'module:module-one', decision: 'USE_INCOMING' }],
          trustedPrincipalId: 'local-user',
          provenance: 'authenticated-host',
        },
        client,
      )
      await executeCollaborationOperation(
        {
          operationId: decided.id,
          expectedVersion: decided.version,
          preparedDigest: decided.preparedDigest!,
          idempotencyKey: 'conflicted',
        },
        client,
      )
      expect(await client.module.findFirst({ where: { targetProjectId: target.id } })).toMatchObject({
        name: 'Incoming edit',
      })

      const invalid = await prepareReceive(client, binding, 'rollback', [
        moduleRecord('module-two', 'Duplicate'),
        moduleRecord('module-three', 'Duplicate'),
      ])
      await expect(
        executeCollaborationOperation(
          {
            operationId: invalid.id,
            expectedVersion: invalid.version,
            preparedDigest: invalid.preparedDigest!,
            idempotencyKey: 'rollback',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.module.count({ where: { targetProjectId: target.id, name: 'Duplicate' } })).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('recovers an uncertain receive from its operation ref without refetching or advancing it', async () => {
    const { client, binding } = await fixture({ git: true })
    let linkedWorktree: string | undefined
    try {
      await writeSnapshot(binding.repositoryRoot, [moduleRecord('remote-module', 'Remote')])
      await commitSnapshot(binding.repositoryRoot, 'remote receive snapshot')
      await git(binding.repositoryRoot, 'push', 'origin', 'appraise-0.5')
      let externalEffects = 0
      let operationId: string | undefined
      const input = {
        bindingId: binding.id,
        intent: 'RECEIVE' as const,
        idempotencyKey: 'durable-receive-fetch',
        expectedPolicyVersion: binding.policyVersion,
      }
      linkedWorktree = path.join(
        path.dirname(binding.repositoryRoot),
        `${path.basename(binding.repositoryRoot)}-linked-receive`,
      )
      await git(binding.repositoryRoot, 'worktree', 'add', '-b', 'linked-receive', linkedWorktree)
      const linkedIdentity = await inspectRepository(linkedWorktree, binding.remoteName)
      const primaryIdentity = await inspectRepository(binding.repositoryRoot, binding.remoteName)
      expect(linkedIdentity.commonDirectory).toBe(primaryIdentity.commonDirectory)
      const competingLease = await client.$transaction(transaction =>
        acquireCollaborationGitMutationLock(transaction, linkedIdentity.commonDirectory, 'linked-receive-owner'),
      )
      await expect(
        prepareCollaborationOperation(input, client, {
          onExternalEffectStarted: () => {
            externalEffects += 1
          },
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(externalEffects).toBe(0)
      await client.$transaction(transaction => releaseCollaborationGitMutationLock(transaction, competingLease))
      await expect(
        prepareCollaborationOperation(input, client, {
          onExternalEffectStarted: id => {
            externalEffects += 1
            operationId = id
          },
          afterFetchBeforeReceiptPersistence: () => {
            throw new Error('injected fetch receipt persistence interruption')
          },
        }),
      ).rejects.toThrow('injected fetch receipt persistence interruption')
      expect(operationId).toBeTruthy()
      expect(await client.collaborationOperation.findUniqueOrThrow({ where: { id: operationId! } })).toMatchObject({
        state: 'PREPARING',
        sourceRevision: null,
        preparedDigest: null,
      })
      await expect(
        client.collaborationOperationArtifact.count({
          where: { operationId: operationId!, kind: 'GIT_RECEIVE_FETCH_OBSERVED' },
        }),
      ).resolves.toBe(0)
      const pinnedSource = await git(
        binding.repositoryRoot,
        'rev-parse',
        `refs/appraise/collaboration/${operationId!}/source`,
      )
      const remoteAdvance = path.join(
        path.dirname(binding.repositoryRoot),
        `${path.basename(binding.repositoryRoot)}-advance`,
      )
      workspaces.push(remoteAdvance)
      await execFile('git', [
        'clone',
        '-b',
        'appraise-0.5',
        path.join(binding.repositoryRoot, 'remote.git'),
        remoteAdvance,
      ])
      await git(remoteAdvance, 'config', 'user.email', 'collaboration@example.test')
      await git(remoteAdvance, 'config', 'user.name', 'Collaboration Test')
      await writeSnapshot(remoteAdvance, [moduleRecord('remote-module-later', 'Remote later')])
      const remoteAdvanceRevision = await commitSnapshot(
        remoteAdvance,
        'remote receive advances after interrupted receipt',
      )
      await git(remoteAdvance, 'push', 'origin', 'appraise-0.5')
      expect(remoteAdvanceRevision).not.toBe(pinnedSource)

      const prepared = await prepareCollaborationOperation(input, client, {
        onExternalEffectStarted: () => {
          externalEffects += 1
        },
      })
      expect(externalEffects).toBe(1)
      expect(prepared).toMatchObject({ id: operationId, state: 'READY', sourceRevision: pinnedSource })
      await expect(
        client.collaborationOperationArtifact.count({
          where: { operationId: operationId!, kind: 'GIT_RECEIVE_FETCH_OBSERVED' },
        }),
      ).resolves.toBe(1)

      const replayed = await prepareCollaborationOperation(input, client, {
        onExternalEffectStarted: () => {
          externalEffects += 1
        },
      })
      expect(externalEffects).toBe(1)
      expect(replayed).toMatchObject({ id: operationId, state: 'READY', sourceRevision: pinnedSource })
      await expect(
        client.collaborationOperationArtifact.findFirstOrThrow({
          where: { operationId: operationId!, kind: 'GIT_RECEIVE_SOURCE' },
        }),
      ).resolves.toMatchObject({ payloadJson: expect.stringContaining('snapshotHash') })
    } finally {
      if (linkedWorktree) {
        await git(binding.repositoryRoot, 'worktree', 'remove', '--force', linkedWorktree).catch(() => undefined)
      }
      await client.$disconnect()
    }
  })

  it('recovers an interrupted receive materialization from its durable worktree intent without adding a second worktree', async () => {
    const { client, binding } = await fixture({ git: true })
    try {
      await writeSnapshot(binding.repositoryRoot, [
        moduleRecord('interrupted-materialization', 'Interrupted materialization'),
      ])
      await commitSnapshot(binding.repositoryRoot, 'receive materialization snapshot')
      await git(binding.repositoryRoot, 'push', 'origin', 'appraise-0.5')
      const input = {
        bindingId: binding.id,
        intent: 'RECEIVE' as const,
        idempotencyKey: 'interrupted-receive-materialization',
        expectedPolicyVersion: binding.policyVersion,
      }
      let operationId: string | undefined
      let managedWorktreePath: string | undefined
      let worktreeAdds = 0

      await expect(
        prepareCollaborationOperation(input, client, {
          onExternalEffectStarted: id => {
            operationId = id
          },
          afterReceiveMaterializationWorktreeAdded: async worktreePath => {
            worktreeAdds += 1
            managedWorktreePath = worktreePath
            expect(operationId).toBeTruthy()
            await expect(
              client.collaborationOperationArtifact.findFirst({
                where: { operationId: operationId!, kind: 'GIT_RECEIVE_MATERIALIZATION_WORKTREE' },
              }),
            ).resolves.toMatchObject({ payloadJson: expect.stringContaining(worktreePath) })
            await expect(
              client.collaborationJournalEntry.findFirst({
                where: { operationId: operationId!, boundary: 'RECEIVE_MATERIALIZATION_WORKTREE_INTENT' },
              }),
            ).resolves.toMatchObject({ status: 'STARTED' })
            throw new Error('injected receive materialization interruption')
          },
        }),
      ).rejects.toThrow('injected receive materialization interruption')

      expect(operationId).toBeTruthy()
      expect(managedWorktreePath).toBeTruthy()
      expect(worktreeAdds).toBe(1)
      expect(await client.collaborationOperation.findUniqueOrThrow({ where: { id: operationId! } })).toMatchObject({
        state: 'PREPARING',
        preparedDigest: null,
      })
      expect((await fs.lstat(managedWorktreePath!)).isDirectory()).toBe(true)
      await expect(
        client.collaborationJournalEntry.count({
          where: { operationId: operationId!, boundary: 'RECEIVE_MATERIALIZATION_WORKTREE_CLEANED' },
        }),
      ).resolves.toBe(0)

      const recovered = await prepareCollaborationOperation(input, client)
      expect(recovered).toMatchObject({ id: operationId, state: 'READY' })
      expect(worktreeAdds).toBe(1)
      await expect(fs.lstat(managedWorktreePath!)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(
        client.collaborationJournalEntry.count({
          where: {
            operationId: operationId!,
            boundary: 'RECEIVE_MATERIALIZATION_WORKTREE_CLEANED',
            status: 'COMPLETED',
          },
        }),
      ).resolves.toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('preserves a substituted RECEIVE worktree instead of deleting its evidence during cleanup', async () => {
    const { client, binding } = await fixture({ git: true })
    let managedWorktreePath: string | undefined
    try {
      await writeSnapshot(binding.repositoryRoot, [moduleRecord('receive-cleanup-substitution', 'Receive cleanup')])
      await commitSnapshot(binding.repositoryRoot, 'receive cleanup substitution snapshot')
      await git(binding.repositoryRoot, 'push', 'origin', 'appraise-0.5')
      await expect(
        prepareCollaborationOperation(
          {
            bindingId: binding.id,
            intent: 'RECEIVE',
            idempotencyKey: 'receive-cleanup-substitution',
            expectedPolicyVersion: binding.policyVersion,
          },
          client,
          {
            beforeReceiveMaterializationWorktreeCleanup: async worktreePath => {
              managedWorktreePath = worktreePath
              await git(binding.repositoryRoot, 'worktree', 'remove', '--force', worktreePath)
              await fs.symlink(binding.repositoryRoot, worktreePath, 'dir')
            },
          },
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(managedWorktreePath).toBeTruthy()
      expect((await fs.lstat(managedWorktreePath!)).isSymbolicLink()).toBe(true)
      await expect(
        client.collaborationJournalEntry.count({
          where: { boundary: 'RECEIVE_MATERIALIZATION_WORKTREE_CLEANED' },
        }),
      ).resolves.toBe(0)
    } finally {
      if (managedWorktreePath) await fs.unlink(managedWorktreePath).catch(() => undefined)
      await client.$disconnect()
    }
  })

  it('blocks a receive when post-fetch source belongs to a different project than earlier exchanges', async () => {
    const { client, binding } = await fixture({ git: true })
    try {
      const earlier = await prepareReceive(client, binding, 'earlier-exchange', [moduleRecord('module-one', 'One')])
      await continueAcceptedCollaborationOperation({ operationId: earlier.id }, client)
      await writeSnapshot(binding.repositoryRoot, [moduleRecord('remote-invalid-module', 'Remote invalid')])
      await commitSnapshot(binding.repositoryRoot, 'remote invalid receive snapshot')
      await git(binding.repositoryRoot, 'push', 'origin', 'appraise-0.5')
      await client.collaborationBinding.update({
        where: { id: binding.id },
        data: { portableProjectId: 'different-project' },
      })
      let operationId: string | undefined
      await expect(
        prepareCollaborationOperation(
          {
            bindingId: binding.id,
            intent: 'RECEIVE',
            idempotencyKey: 'invalid-receive-fetch',
            expectedPolicyVersion: binding.policyVersion,
          },
          client,
          { onExternalEffectStarted: id => (operationId = id) },
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(operationId).toBeTruthy()
      expect(await client.collaborationOperation.findUniqueOrThrow({ where: { id: operationId! } })).toMatchObject({
        state: 'BLOCKED',
        blockerJson: expect.stringContaining('RECEIVE_POST_FETCH_VALIDATION_FAILED'),
      })
      await expect(
        client.collaborationOperationArtifact.count({
          where: { operationId: operationId!, kind: 'GIT_RECEIVE_FETCH_OBSERVED' },
        }),
      ).resolves.toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('publishes through durable filesystem boundaries and blocks external repository edits', async () => {
    const { client, binding, target } = await fixture({ git: true })
    try {
      await client.module.create({ data: { id: 'local-module', name: 'Local', targetProjectId: target.id } })
      await git(binding.repositoryRoot, 'push', 'origin', 'appraise-0.5')
      const publicationPolicy = await updateCollaborationPolicy(
        {
          bindingId: binding.id,
          changes: { PUSH: true },
          trustedPrincipalId: 'local-user',
          provenance: 'authenticated-host',
        },
        client,
      )
      const first = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'PUBLISH',
          idempotencyKey: 'publish-one',
          expectedPolicyVersion: publicationPolicy.policyVersion,
        },
        client,
      )
      expect(first.state).toBe('READY')
      const identity = await inspectRepository(binding.repositoryRoot, binding.remoteName)
      expect(first.targetRevision).toBe(identity.head)
      const conflictingLease = await client.$transaction(transaction =>
        acquireCollaborationGitMutationLock(transaction, identity.commonDirectory, 'concurrent-git-owner'),
      )
      await expect(
        executeCollaborationOperation(
          {
            operationId: first.id,
            expectedVersion: first.version,
            preparedDigest: first.preparedDigest!,
            idempotencyKey: 'publish-one',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.collaborationOperation.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
        state: 'READY',
        version: first.version,
      })
      await client.$transaction(transaction => releaseCollaborationGitMutationLock(transaction, conflictingLease))
      const completed = await executeCollaborationOperation(
        {
          operationId: first.id,
          expectedVersion: first.version,
          preparedDigest: first.preparedDigest!,
          idempotencyKey: 'publish-one',
        },
        client,
      )
      const receipt = JSON.parse(completed.receiptJson!) as { publishedSnapshotHash: string }
      expect(receipt.publishedSnapshotHash).toMatch(/^[a-f0-9]{64}$/)
      // The next preparation records the installed strict snapshot as its
      // expected previous state, so an unchanged second publication is safe.
      const validSecond = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'PUBLISH',
          idempotencyKey: 'publish-two-valid',
          expectedPolicyVersion: publicationPolicy.policyVersion,
        },
        client,
      )
      const completedSecond = await continueAcceptedCollaborationOperation({ operationId: validSecond.id }, client)
      expect(completedSecond).toMatchObject({ state: 'COMPLETED' })
      expect(completedSecond.sourceRevision).toMatch(/^[a-f0-9]{40}$/)
      expect(await git(binding.repositoryRoot, 'ls-remote', 'origin', 'refs/heads/appraise-0.5')).toContain(
        completedSecond.sourceRevision!,
      )
      expect(
        await client.collaborationOperationStep.findMany({
          where: { operationId: validSecond.id },
          orderBy: { ordinal: 'asc' },
          select: { kind: true, state: true },
        }),
      ).toEqual([
        { kind: 'INSTALL_SNAPSHOT', state: 'COMPLETED' },
        { kind: 'CREATE_COMMIT', state: 'COMPLETED' },
        { kind: 'PUSH_REMOTE', state: 'COMPLETED' },
        { kind: 'FINALIZE', state: 'COMPLETED' },
      ])
      const recordPath = path.join(binding.repositoryRoot, 'appraise', 'collaboration', 'modules')
      await fs.writeFile(path.join(recordPath, (await fs.readdir(recordPath))[0]!), 'external edit')
      const second = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'PUBLISH',
          idempotencyKey: 'publish-three-external-edit',
          expectedPolicyVersion: publicationPolicy.policyVersion,
        },
        client,
      )
      await expect(
        executeCollaborationOperation(
          {
            operationId: second.id,
            expectedVersion: second.version,
            preparedDigest: second.preparedDigest!,
            idempotencyKey: 'publish-three-external-edit',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.collaborationOperation.findUnique({ where: { id: second.id } })).toMatchObject({
        state: 'BLOCKED',
      })
    } finally {
      await client.$disconnect()
    }
  }, 15_000)

  it('does not certify a publication when the repository common directory changes after installation', async () => {
    const { client, binding, target } = await fixture({ git: true })
    try {
      await client.module.create({
        data: { id: 'retargeted-publication-module', name: 'Retargeted', targetProjectId: target.id },
      })
      const publicationPolicy = await updateCollaborationPolicy(
        {
          bindingId: binding.id,
          changes: { PUSH: true },
          trustedPrincipalId: 'local-user',
          provenance: 'authenticated-host',
        },
        client,
      )
      const prepared = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'PUBLISH',
          idempotencyKey: 'publication-retarget-after-install',
          expectedPolicyVersion: publicationPolicy.policyVersion,
        },
        client,
      )
      let inspections = 0
      await expect(
        executeCollaborationOperation(
          {
            operationId: prepared.id,
            expectedVersion: prepared.version,
            preparedDigest: prepared.preparedDigest!,
            idempotencyKey: prepared.idempotencyKey,
          },
          client,
          {
            inspectRepository: async (repositoryRoot, remote) => {
              inspections += 1
              const identity = await inspectRepository(repositoryRoot, remote)
              return inspections >= 3
                ? { ...identity, commonDirectory: `${identity.commonDirectory}-retargeted` }
                : identity
            },
          },
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(inspections).toBe(3)
      expect(await client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } })).toMatchObject({
        state: 'APPLYING',
      })
      expect(
        await client.collaborationOperationStep.findUniqueOrThrow({
          where: { operationId_ordinal: { operationId: prepared.id, ordinal: 0 } },
        }),
      ).toMatchObject({ state: 'RUNNING' })
    } finally {
      await client.$disconnect()
    }
  })

  it('reconciles a crashed filesystem publication to a durable completed or retryable state', async () => {
    const { client, binding, target } = await fixture({ git: true })
    try {
      await client.module.create({ data: { id: 'recovery-module', name: 'Recovered', targetProjectId: target.id } })
      const prepared = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'PUBLISH',
          idempotencyKey: 'filesystem-recovery-completed',
          expectedPolicyVersion: binding.policyVersion,
        },
        client,
      )
      const intendedRecords = [moduleRecord('recovery-module', 'Recovered')]
      const intended = buildCollaborationSnapshotFiles(intendedRecords, 'portable-project')
      await writeSnapshot(binding.repositoryRoot, intendedRecords)
      const completedIntent = {
        schema: 'appraise.repository-collaboration.filesystem-step-intent/v1',
        operationId: prepared.id,
        ordinal: 0,
        kind: 'INSTALL_SNAPSHOT',
        requestVersion: prepared.version,
        executorEpoch: 1,
        localReadSetHash: (await client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } }))
          .localReadSetHash,
        snapshotHash: intended.snapshotHash,
      }
      const appraiseDirectory = path.join(binding.repositoryRoot, 'appraise')
      await client.collaborationOperation.update({
        where: { id: prepared.id },
        data: {
          state: 'APPLYING',
          executorEpoch: 1,
          version: { increment: 1 },
          mutationJournalJson: JSON.stringify([
            {
              boundary: 'INSTALLED',
              stagingPath: path.join(appraiseDirectory, `.collaboration-staging-${prepared.id}`),
              backupPath: path.join(appraiseDirectory, `.collaboration-backup-${prepared.id}`),
            },
          ]),
        },
      })
      const applying = await client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } })
      await client.collaborationOperationStep.update({
        where: { operationId_ordinal: { operationId: prepared.id, ordinal: 0 } },
        data: {
          state: 'RUNNING',
          requestVersion: prepared.version,
          intentJson: JSON.stringify(completedIntent),
          intentHash: collaborationHash(completedIntent),
          executorEpoch: 1,
          startedVersion: applying.version,
        },
      })
      let recoveryInspections = 0
      let recoveryEffects = 0
      await expect(
        recoverCollaborationOperationFilesystem(prepared.id, client, {
          inspectRepository: async (repositoryRoot, remote) => {
            recoveryInspections += 1
            const identity = await inspectRepository(repositoryRoot, remote)
            return recoveryInspections >= 2
              ? { ...identity, commonDirectory: `${identity.commonDirectory}-retargeted` }
              : identity
          },
          recoverCollaborationSnapshot: async () => {
            recoveryEffects += 1
            throw new Error('recovery effect should not begin after a pre-effect retarget')
          },
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(recoveryInspections).toBe(2)
      expect(recoveryEffects).toBe(0)
      expect(await client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } })).toMatchObject({
        state: 'APPLYING',
      })
      await expect(recoverCollaborationOperationFilesystem(prepared.id, client)).resolves.toMatchObject({
        classification: 'VERIFIED_COMPLETED',
        operation: { state: 'READY' },
      })
      expect(
        await client.collaborationOperationStep.findUnique({
          where: { operationId_ordinal: { operationId: prepared.id, ordinal: 0 } },
        }),
      ).toMatchObject({ state: 'COMPLETED', requestVersion: prepared.version })

      const priorRecords = [moduleRecord('prior-module', 'Prior')]
      const prior = buildCollaborationSnapshotFiles(priorRecords, 'portable-project')
      await fs.rm(path.join(binding.repositoryRoot, 'appraise', 'collaboration'), { recursive: true, force: true })
      await writeSnapshot(binding.repositoryRoot, priorRecords)
      await client.module.update({ where: { id: 'recovery-module' }, data: { name: 'Retry' } })
      const retry = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'PUBLISH',
          idempotencyKey: 'filesystem-recovery-retry',
          expectedPolicyVersion: binding.policyVersion,
        },
        client,
      )
      const retrySnapshot = buildCollaborationSnapshotFiles(
        [moduleRecord('recovery-module', 'Retry')],
        'portable-project',
      )
      const retryIntent = {
        ...completedIntent,
        operationId: retry.id,
        requestVersion: retry.version,
        snapshotHash: retrySnapshot.snapshotHash,
      }
      const retryBackup = path.join(appraiseDirectory, `.collaboration-backup-${retry.id}`)
      const retryStaging = path.join(appraiseDirectory, `.collaboration-staging-${retry.id}`)
      await fs.rename(path.join(appraiseDirectory, 'collaboration'), retryBackup)
      await client.collaborationOperation.update({
        where: { id: retry.id },
        data: {
          state: 'APPLYING',
          executorEpoch: 1,
          version: { increment: 1 },
          mutationJournalJson: JSON.stringify([
            { boundary: 'PREVIOUS_BACKED_UP', stagingPath: retryStaging, backupPath: retryBackup },
          ]),
        },
      })
      const retryApplying = await client.collaborationOperation.findUniqueOrThrow({ where: { id: retry.id } })
      await client.collaborationOperationStep.update({
        where: { operationId_ordinal: { operationId: retry.id, ordinal: 0 } },
        data: {
          state: 'RUNNING',
          requestVersion: retry.version,
          intentJson: JSON.stringify(retryIntent),
          intentHash: collaborationHash(retryIntent),
          executorEpoch: 1,
          startedVersion: retryApplying.version,
        },
      })
      await expect(recoverCollaborationOperationFilesystem(retry.id, client)).resolves.toMatchObject({
        classification: 'SAFE_NO_EFFECT_RETRY',
        operation: { state: 'READY' },
      })
      expect(
        await client.collaborationOperationStep.findUnique({
          where: { operationId_ordinal: { operationId: retry.id, ordinal: 0 } },
        }),
      ).toMatchObject({ state: 'PENDING', requestVersion: null, intentHash: null })
      await expect(readCollaborationSnapshot(path.join(appraiseDirectory, 'collaboration'))).resolves.toMatchObject({
        snapshotHash: prior.snapshotHash,
      })
    } finally {
      await client.$disconnect()
    }
  })

  it('durably reconciles a reviewed snapshot through Git, SQLite, remote push, cleanup, and finalization', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-collaboration-reconcile-'))
    workspaces.push(workspace)
    const remote = path.join(workspace, 'remote.git')
    const local = path.join(workspace, 'local')
    const incoming = path.join(workspace, 'incoming')
    await execFile('git', ['init', '--bare', '--initial-branch=appraise-0.5', remote])
    await execFile('git', ['clone', remote, local])
    await git(local, 'config', 'user.email', 'collaboration@example.test')
    await git(local, 'config', 'user.name', 'Collaboration Test')

    const baseline = [moduleRecord('module-base', 'Base')]
    await writeSnapshot(local, baseline)
    await commitSnapshot(local, 'baseline collaboration snapshot')
    await git(local, 'push', 'origin', 'appraise-0.5')

    const targetRecords = [...baseline, moduleRecord('module-target', 'Target only')]
    await writeSnapshot(local, targetRecords)
    const targetRevision = await commitSnapshot(local, 'local collaboration change')

    await execFile('git', ['clone', remote, incoming])
    await git(incoming, 'config', 'user.email', 'collaboration@example.test')
    await git(incoming, 'config', 'user.name', 'Collaboration Test')
    const sourceRecords = [...baseline, moduleRecord('module-source', 'Source only')]
    await writeSnapshot(incoming, sourceRecords)
    const sourceRevision = await commitSnapshot(incoming, 'remote collaboration change')
    await git(incoming, 'push', 'origin', 'appraise-0.5')
    await git(local, 'fetch', 'origin', 'appraise-0.5')

    const databasePath = path.join(workspace, 'appraise.db')
    await copyMigratedTestDatabase(databasePath)
    const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
    try {
      const target = await createTargetProjectFixture(client, {
        id: 'reconcile-target',
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `path:${local}`,
        canonicalPath: local,
        displayName: 'Reconciliation fixture',
        fingerprint: `sha256:${'b'.repeat(64)}`,
      })
      const connected = await connectCollaboration(
        {
          targetProjectId: target.id,
          repositoryRoot: local,
          trackedBranch: 'appraise-0.5',
          portableProjectId: 'portable-project',
          trustedPrincipalId: 'local-user',
          provenance: 'authenticated-host',
        },
        client,
      )
      const binding = await updateCollaborationPolicy(
        {
          bindingId: connected.id,
          changes: { INTEGRATE: true, RESOLVE: true, PUSH: true },
          trustedPrincipalId: 'local-user',
          provenance: 'authenticated-host',
        },
        client,
      )
      const prepared = await prepareCollaborationOperation(
        {
          bindingId: binding.id,
          intent: 'RECONCILE',
          idempotencyKey: 'reconcile-one',
          expectedPolicyVersion: binding.policyVersion,
          incomingRecords: sourceRecords,
          sourceRevision,
          targetRevision,
        },
        client,
      )
      expect(prepared.state).toBe('PREPARING')
      expect(prepared.acceptedDigest).toBeNull()
      expect(prepared.preparedDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
      expect(
        await client.collaborationOperationStep.findMany({
          where: { operationId: prepared.id },
          orderBy: { ordinal: 'asc' },
          select: { kind: true, requiredPermission: true },
        }),
      ).toEqual([
        { kind: 'CREATE_MERGE_COMMIT', requiredPermission: 'RESOLVE' },
        { kind: 'FAST_FORWARD_LOCAL', requiredPermission: 'INTEGRATE' },
        { kind: 'APPLY_DATABASE', requiredPermission: 'INTEGRATE' },
        { kind: 'PUSH_REMOTE', requiredPermission: 'PUSH' },
        { kind: 'CLEANUP_WORKTREE', requiredPermission: 'RESOLVE' },
        { kind: 'FINALIZE', requiredPermission: 'OBSERVE' },
      ])

      const proposalPreparation = await prepareDivergentCollaborationReconciliation(
        {
          operationId: prepared.id,
          expectedVersion: prepared.version,
          preparedDigest: prepared.preparedDigest!,
        },
        client,
      )
      const reviewedRecords = [...baseline, ...targetRecords.slice(1), ...sourceRecords.slice(1)]
      const reviewedSnapshot = buildCollaborationSnapshotFiles(reviewedRecords)
      await expect(
        client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } }),
      ).resolves.toMatchObject({ state: 'READY', acceptedDigest: null })
      await client.collaborationOperation.update({
        where: { id: prepared.id },
        data: { acceptedDigest: 'f'.repeat(64) },
      })
      await expect(
        proposeDivergentCollaborationReconciliation(
          {
            operationId: prepared.id,
            expectedVersion: prepared.version,
            preparedDigest: prepared.preparedDigest!,
            records: reviewedRecords,
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await client.collaborationOperation.update({
        where: { id: prepared.id },
        data: { acceptedDigest: null },
      })
      const proposal = await proposeDivergentCollaborationReconciliation(
        {
          operationId: prepared.id,
          expectedVersion: prepared.version,
          preparedDigest: prepared.preparedDigest!,
          records: reviewedRecords,
        },
        client,
      )
      await assertDivergentCollaborationReadyForIntegration(
        {
          operationId: prepared.id,
          expectedVersion: proposal.operationVersion,
          preparedDigest: prepared.preparedDigest!,
          review: proposal.review,
        },
        client,
      )
      expect(proposalPreparation.operationId).toBe(prepared.id)
      expect(proposal.review.proposedSnapshotHash).toBe(reviewedSnapshot.snapshotHash)

      const accepted = await decideDivergentCollaborationProposal(
        {
          operationId: prepared.id,
          expectedVersion: proposal.operationVersion,
          preparedDigest: prepared.preparedDigest!,
          reviewDigest: `sha256:${proposal.review.reviewDigest}`,
          decision: 'ACCEPT',
          trustedPrincipalId: 'local-user',
          provenance: 'local-ui',
        },
        client,
      )

      await expect(
        proposeDivergentCollaborationReconciliation(
          {
            operationId: prepared.id,
            expectedVersion: accepted.version,
            preparedDigest: prepared.preparedDigest!,
            records: reviewedRecords,
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(client.collaborationDecision.count({ where: { operationId: prepared.id } })).resolves.toBe(1)
      await expect(
        client.collaborationOperationArtifact.count({
          where: { operationId: prepared.id, kind: 'DIVERGENT_ACCEPTED_PROPOSAL' },
        }),
      ).resolves.toBe(1)
      await expect(
        client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } }),
      ).resolves.toMatchObject({
        state: 'READY',
        acceptedDigest: proposal.review.reviewDigest,
        version: accepted.version,
      })
      await expect(
        decideCollaborationOperation(
          {
            operationId: prepared.id,
            expectedVersion: accepted.version,
            preparedDigest: prepared.preparedDigest!,
            decisions: [{ recordKey: 'module:module-base', decision: 'USE_INCOMING' }],
            trustedPrincipalId: 'local-user',
            provenance: 'authenticated-host',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        client.collaborationOperation.findUniqueOrThrow({ where: { id: prepared.id } }),
      ).resolves.toMatchObject({
        state: 'READY',
        acceptedDigest: proposal.review.reviewDigest,
        version: accepted.version,
      })
      await expect(
        client.collaborationOperationStep.count({ where: { operationId: prepared.id, state: { not: 'PENDING' } } }),
      ).resolves.toBe(0)

      const merged = await executeNext(client, accepted)
      expect(merged.version).toBeGreaterThan(prepared.version)
      expect(merged.sourceRevision).toMatch(/^[a-f0-9]{40}$/)
      // A lost response may replay only the request version that produced the
      // current operation version; it must not start the following Git step.
      await expect(executeNext(client, accepted)).resolves.toMatchObject({
        id: merged.id,
        version: merged.version,
        sourceRevision: merged.sourceRevision,
      })
      expect(
        await client.collaborationOperationStep.findFirst({
          where: { operationId: prepared.id, state: 'PENDING' },
          orderBy: { ordinal: 'asc' },
          select: { kind: true },
        }),
      ).toEqual({ kind: 'FAST_FORWARD_LOCAL' })

      const integrated = await executeNext(client, merged)
      const applied = await executeNext(client, integrated)
      const pushed = await executeNext(client, applied)
      const cleaned = await executeNext(client, pushed)
      const completed = await executeNext(client, cleaned)

      const mergeCommit = merged.sourceRevision!
      expect((await git(local, 'rev-list', '--parents', '-n', '1', mergeCommit)).split(' ')).toEqual([
        mergeCommit,
        sourceRevision,
        targetRevision,
      ])
      expect((await readCollaborationSnapshot(path.join(local, 'appraise', 'collaboration'))).snapshotHash).toBe(
        reviewedSnapshot.snapshotHash,
      )
      expect(await git(local, 'ls-remote', 'origin', 'refs/heads/appraise-0.5')).toContain(mergeCommit)
      expect(await client.module.findMany({ where: { targetProjectId: target.id }, orderBy: { name: 'asc' } })).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Base', collaborationManaged: true }),
          expect.objectContaining({ name: 'Source only', collaborationManaged: true }),
          expect.objectContaining({ name: 'Target only', collaborationManaged: true }),
        ]),
      )
      expect(await client.collaborationBaseline.count({ where: { repositoryRevision: mergeCommit } })).toBe(3)
      expect(completed.state).toBe('COMPLETED')
      expect(completed.completedAt).toBeTruthy()
      expect(completed.preparedDigest).toBe(prepared.preparedDigest)
      expect(completed.version).toBeGreaterThan(cleaned.version)
      expect(
        await client.collaborationOperationStep.findMany({
          where: { operationId: prepared.id },
          orderBy: { ordinal: 'asc' },
          select: { state: true },
        }),
      ).toEqual(Array.from({ length: 6 }, () => ({ state: 'COMPLETED' })))
    } finally {
      await client.$disconnect()
    }
  }, 15_000)
})
