import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { PrismaClient } from '@prisma/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase } from '@/test/migrated-test-database'

import { connectCollaboration } from './binding-service'
import { missingManifestGuidance } from '@/lib/repository-collaboration/reader'
import { readCollaborationExchangeReview } from './exchange-review-service'
import { getCollaborationStatus, readCollaborationChanges, readCollaborationOperation } from './query-service'

const fixtures: Array<{ client: PrismaClient; workspace: string }> = []
const beginning = new Date('2026-09-09T00:00:00.000Z')

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map(async ({ client, workspace }) => {
      await client.$disconnect()
      await fs.rm(workspace, { recursive: true, force: true })
    }),
  )
})

async function fixture() {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-collaboration-status-'))
  await fs.mkdir(path.join(workspace, '.git'))
  const databasePath = path.join(workspace, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  fixtures.push({ client, workspace })
  const target = await client.targetProject.create({
    data: {
      id: `target-${path.basename(workspace)}`,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `path:${workspace}`,
      canonicalPath: workspace,
      displayName: 'Status fixture',
      fingerprint: `sha256:${'c'.repeat(64)}`,
    },
  })
  const binding = await connectCollaboration(
    {
      targetProjectId: target.id,
      repositoryRoot: workspace,
      trackedBranch: 'appraise-0.5',
      portableProjectId: 'status-project',
      trustedPrincipalId: 'local-user',
      provenance: 'authenticated-host',
    },
    client,
  )
  return { client, binding, target }
}

describe('collaboration status scheduler boundary', () => {
  it('runs a due remote check through status exactly once per next-check window', async () => {
    const { client, binding, target } = await fixture()
    const observeRemote = vi.fn(async (bindingId: string) => expect(bindingId).toBe(binding.id))

    await expect(getCollaborationStatus(target.id, client, { now: beginning, observeRemote })).resolves.toMatchObject({
      id: binding.id,
    })
    expect(observeRemote).toHaveBeenCalledTimes(1)
    expect(await client.collaborationBinding.findUnique({ where: { id: binding.id } })).toMatchObject({
      nextRemoteCheckAt: new Date(beginning.getTime() + 300_000),
    })

    await getCollaborationStatus(target.id, client, {
      now: new Date(beginning.getTime() + 60_000),
      observeRemote,
    })
    expect(observeRemote).toHaveBeenCalledTimes(1)
  })
})

describe('passive collaboration reads', () => {
  it('finds an aged-out operation by exact ownership without ticking or exposing raw diagnostic data', async () => {
    const { client, binding, target } = await fixture()
    const foreign = await client.targetProject.create({
      data: {
        kind: target.kind,
        displayName: target.displayName,
        canonicalIdentity: target.canonicalIdentity + '-other',
        fingerprint: `sha256:${'b'.repeat(64)}`,
      },
    })
    const foreignBinding = await client.collaborationBinding.create({
      data: {
        targetProjectId: foreign.id,
        portableProjectId: 'foreign',
        repositoryRoot: binding.repositoryRoot + '-other',
        trackedBranch: binding.trackedBranch,
      },
    })
    const operation = {
      intent: 'PUBLISH' as const,
      trigger: 'test',
      policyVersion: binding.policyVersion,
      state: 'COMPLETED' as const,
    }
    const aged = await client.collaborationOperation.create({
      data: {
        ...operation,
        bindingId: binding.id,
        idempotencyKey: 'older',
        createdAt: beginning,
        blockerJson: JSON.stringify({ detail: 'PRIVATE_CHECKOUT_DIAGNOSTIC' }),
        receiptJson: JSON.stringify({ detail: 'PRIVATE_MUTATION_RECEIPT' }),
      },
    })
    await client.collaborationOperation.createMany({
      data: Array.from({ length: 50 }, (_, index) => ({
        ...operation,
        bindingId: binding.id,
        idempotencyKey: 'recent-' + index,
        createdAt: new Date(beginning.getTime() + index + 1),
      })),
    })
    const other = await client.collaborationOperation.create({
      data: { ...operation, bindingId: foreignBinding.id, idempotencyKey: 'same-name-project' },
    })
    const overview = await readCollaborationChanges(target.id, client)
    expect(overview?.history).toHaveLength(50)
    expect(overview?.history.map(row => row.id)).not.toContain(aged.id)
    const exact = await readCollaborationOperation(target.id, aged.id, client)
    expect(exact).toMatchObject({ id: aged.id, state: 'COMPLETED' })
    expect(JSON.stringify(exact)).not.toMatch(/PRIVATE_CHECKOUT_DIAGNOSTIC|PRIVATE_MUTATION_RECEIPT/)
    const blocked = await client.collaborationOperation.create({
      data: {
        ...operation,
        bindingId: binding.id,
        intent: 'RECEIVE',
        state: 'BLOCKED',
        idempotencyKey: 'missing-manifest',
        blockerJson: JSON.stringify({
          kind: 'RECEIVE_POST_FETCH_VALIDATION_FAILED',
          message: missingManifestGuidance,
          detail: 'PRIVATE_CHECKOUT_DIAGNOSTIC',
        }),
      },
    })
    expect((await readCollaborationChanges(target.id, client))?.active?.id).toBe(blocked.id)
    const review = await readCollaborationExchangeReview(target.id, blocked.id, client)
    expect(review?.guidance).toBe(missingManifestGuidance)
    expect(JSON.stringify(review)).not.toContain('PRIVATE_CHECKOUT_DIAGNOSTIC')
    await client.collaborationOperation.update({
      where: { id: blocked.id },
      data: {
        blockerJson: JSON.stringify({
          kind: 'RECEIVE_POST_FETCH_VALIDATION_FAILED',
          message: 'PRIVATE_CHECKOUT_DIAGNOSTIC',
        }),
      },
    })
    const invalid = await readCollaborationExchangeReview(target.id, blocked.id, client)
    expect(invalid?.guidance).toContain('are not valid')
    expect(JSON.stringify(invalid)).not.toContain('PRIVATE_CHECKOUT_DIAGNOSTIC')
    await expect(readCollaborationExchangeReview(foreign.id, blocked.id, client)).resolves.toBeNull()
    await expect(readCollaborationOperation(target.id, other.id, client)).resolves.toBeNull()
    await expect(readCollaborationOperation(foreign.id, aged.id, client)).resolves.toBeNull()
    await expect(readCollaborationOperation(target.id, 'missing-op', client)).resolves.toBeNull()
    await expect(readCollaborationOperation(target.id, 'x'.repeat(201), client)).resolves.toBeNull()
    expect(await client.collaborationBinding.findUnique({ where: { id: binding.id } })).toMatchObject({
      nextRemoteCheckAt: binding.nextRemoteCheckAt,
      lastRemoteCheckAt: binding.lastRemoteCheckAt,
      updatedAt: binding.updatedAt,
    })
  })
})
