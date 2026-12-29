import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'

import { journeyConversationPrefix } from '@/lib/conversation/journey-thread'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { listWorkspaceHistory, workspaceHistoryPageSize } from './workspace-history'

it('searches older chats and Journey titles within one project, with stable pages', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-history-'))
  const database = join(directory, 'history.db')
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  const projectA = 'history-a'
  const projectB = 'history-b'
  try {
    await copyMigratedTestDatabase(database)
    for (const id of [projectA, projectB]) {
      await createTargetProjectFixture(client, {
        id,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'history:' + id,
        fingerprint: id,
        displayName: id,
      })
    }
    expect(await listWorkspaceHistory(projectA, '', 1, client)).toEqual({ items: [], hasMore: false })

    const older = new Date('2025-01-01T00:00:00Z')
    const newer = new Date('2025-02-01T00:00:00Z')
    await client.projectConversation.createMany({
      data: [
        ...Array.from({ length: 35 }, (_, i) => ({
          id: 'recent-' + i.toString().padStart(2, '0'),
          targetProjectId: projectA,
          title: 'Recent chat ' + i,
          updatedAt: newer,
        })),
        { id: 'older-a', targetProjectId: projectA, title: 'Older checkout %_', updatedAt: older },
        { id: 'older-b', targetProjectId: projectB, title: 'Older checkout %_', updatedAt: older },
        {
          id: 'journey-thread',
          targetProjectId: projectA,
          title: 'Checkout Journey',
          initialIdempotencyKey: journeyConversationPrefix + 'journey-a',
        },
      ],
    })
    await client.qualityJourney.create({
      data: {
        id: 'journey-a',
        targetProjectId: projectA,
        rootIdempotencyKey: 'start',
        rootRequestHash: 'fixture',
        activeCycleId: 'cycle',
        stateHash: 'fixture',
        updatedAt: older,
        revisions: {
          create: {
            id: 'revision-a',
            revision: 1,
            contentJson: JSON.stringify({ objective: 'Checkout Journey' }),
            contentHash: 'fixture',
          },
        },
      },
    })
    await client.qualityJourneyDraft.create({
      data: {
        id: 'draft-a',
        targetProjectId: projectA,
        createIdempotencyKey: 'draft',
        createRequestHash: 'fixture',
        draftHash: 'fixture',
        status: 'ARCHIVED',
        requirementJson: JSON.stringify({ objective: 'Archived checkout draft' }),
        updatedAt: older,
      },
    })

    await client.projectConversationMessage.createMany({
      data: [
        'older-a',
        'older-b',
        'journey-thread',
        ...Array.from({ length: 35 }, (_, i) => 'recent-' + i.toString().padStart(2, '0')),
      ].map((conversationId, i) => ({
        conversationId,
        ordinal: 1,
        role: i === 0 ? 'USER' : 'APPRAISE',
        turnId: 'turn-' + i,
        content:
          i === 1
            ? 'Foreign only'
            : i === 2
              ? 'Cerulean journey note'
              : i === 0
                ? 'Cerulean literal %_ marker Ωμέγα Key port-İstanbul'
                : 'Repeated word',
        contextJson: '{"private":"metadata only"}',
      })),
    })
    expect((await listWorkspaceHistory(projectA, 'ωμέγα', 1, client)).items.map(row => row.id)).toEqual(['older-a'])
    for (const query of ['key', 'port-i']) {
      expect((await listWorkspaceHistory(projectA, query, 1, client)).items.map(row => row.id)).toEqual(['older-a'])
    }
    expect((await listWorkspaceHistory(projectA, 'port-istanbul', 1, client)).items).toEqual([])
    const bodies = await listWorkspaceHistory(projectA, 'CeRuLeAn', 1, client)
    expect(bodies.items.map(row => row.id)).toEqual(['older-a', 'journey-a'])
    expect(JSON.stringify(bodies)).not.toContain('literal')
    expect((await listWorkspaceHistory(projectA, 'foreign only', 1, client)).items).toEqual([])
    expect((await listWorkspaceHistory(projectA, 'metadata only', 1, client)).items).toEqual([])
    expect((await listWorkspaceHistory(projectA, 'literal %_', 1, client)).items.map(row => row.id)).toEqual([
      'older-a',
    ])
    expect((await listWorkspaceHistory(projectA, 'repeated word', 2, client)).items).toHaveLength(5)
    expect((await listWorkspaceHistory(projectA, 'cerulean', 1, client, 'journeys')).items.map(row => row.id)).toEqual([
      'journey-a',
    ])
    const first = await listWorkspaceHistory(projectA, '', 1, client)
    const next = await listWorkspaceHistory(projectA, '', 2, client)
    expect(first.items).toHaveLength(workspaceHistoryPageSize)
    expect(first.hasMore).toBe(true)
    expect(next.hasMore).toBe(false)
    expect(next.items.map(item => item.id)).toContain('older-a')
    expect(new Set([...first.items, ...next.items].map(item => item.id)).size).toBe(37)
    const match = await listWorkspaceHistory(projectA, 'ChEcKoUt', 1, client)
    expect(match.items).toEqual([
      { id: 'older-a', kind: 'chat', title: 'Older checkout %_' },
      { id: 'journey-a', kind: 'journey', title: 'Checkout Journey' },
    ])
    expect((await listWorkspaceHistory(projectB, 'checkout', 1, client)).items.map(item => item.id)).toEqual([
      'older-b',
    ])
    for (const [filter, id] of [
      ['chats', 'older-a'],
      ['journeys', 'journey-a'],
    ] as const) {
      expect((await listWorkspaceHistory(projectA, 'checkout', 1, client, filter)).items.map(row => row.id)).toEqual([
        id,
      ])
    }
    await client.qualityJourneyDraft.update({ where: { id: 'draft-a' }, data: { status: 'ACTIVE' } })
    expect((await listWorkspaceHistory(projectA, 'checkout', 1, client)).items.map(row => row.id)).not.toContain(
      'draft-a',
    )
    expect((await listWorkspaceHistory(projectA, '%_', 1, client)).items.map(item => item.id)).toEqual(['older-a'])
    expect(await listWorkspaceHistory(projectA, 'missing', 1, client)).toEqual({ items: [], hasMore: false })
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
