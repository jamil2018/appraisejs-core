import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { historyScope } from '@/services/conversation/chat-history'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { readProjectMemory } from './read'

it('binds user evidence to a completed turn, active module, project and account', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-pilot-'))
  const file = join(dir, 'project.db')
  await copyMigratedTestDatabase(file)
  const db = new PrismaClient({ datasources: { db: { url: 'file:' + file } }, transactionOptions: { timeout: 30000 } })
  try {
    const projectId = randomUUID()
    const accountKey = 'test-profile'
    const account = historyScope('CHATGPT', createHash('sha256').update(accountKey).digest('hex'))
    await createTargetProjectFixture(db, {
      id: projectId,
      kind: 'LOCAL_WORKSPACE',
      displayName: 'North',
      canonicalIdentity: 'pilot:' + projectId,
      fingerprint: projectId,
    })
    const feature = await db.module.create({ data: { name: 'Delivery', targetProjectId: projectId } })
    const thread = await db.projectConversation.create({ data: { title: 'Scope', targetProjectId: projectId } })
    const conversationId = thread.id
    for (const [index, scope] of [account, null, 'different-account', account].entries()) {
      const ordinal = 2 * index + 1
      const turnId = randomUUID()
      await db.projectConversationMessage.create({
        data: {
          conversationId,
          ordinal,
          turnId,
          role: 'USER',
          content: 'Delivery minimum is $' + (40 + index),
          createdAt: new Date(Date.now() + 1000),
        },
      })
      await db.projectConversationMessage.create({
        data: {
          conversationId,
          ordinal: ordinal + 1,
          turnId,
          role: 'APPRAISE',
          content: 'Delivery minimum is $999',
          chatTurn: {
            create: {
              generation: randomUUID(),
              state: index === 3 ? 'cancelled' : 'completed',
              expiresAt: new Date(),
              historyScope: scope,
            },
          },
        },
      })
    }
    const lookup = (key?: string) => readProjectMemory({ projectId, accountKey: key }, db)
    expect((await lookup(accountKey)).facts).toMatchObject([
      { statement: 'Delivery minimum $40', state: 'Provisional' },
    ])
    expect((await lookup('other')).facts).toEqual([])
    expect((await lookup()).facts).toEqual([])
    expect((await readProjectMemory({ projectId: randomUUID(), accountKey }, db)).facts).toEqual([])
    await db.module.update({ where: { id: feature.id }, data: { archivedAt: new Date() } })
    expect((await lookup(accountKey)).facts).toEqual([])
    expect(await db.projectConversationMessage.count({ where: { conversationId } })).toBe(8)
  } finally {
    await db.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
}, 90000)
