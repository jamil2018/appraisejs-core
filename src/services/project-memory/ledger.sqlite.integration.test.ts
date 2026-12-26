import { historyScope } from '@/services/conversation/chat-history'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PrismaClient } from '@prisma/client'
import { expect, it, onTestFinished } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { snapshot, record } from './ledger'
import type { Decision } from './types'
import { decisionSchema } from './contracts'

it('preserves conflict and retirement history across reconnect, deletion and environment drift', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-'))
  const path = join(dir, 'trial.db')
  await copyMigratedTestDatabase(path)
  const connect = () => new PrismaClient({ datasourceUrl: 'file:' + path, transactionOptions: { timeout: 30000 } })
  let client = connect()
  onTestFinished(async () => {
    await client.$disconnect()
    await rm(dir, { recursive: true, force: true })
  })
  const projectId = randomUUID()
  await createTargetProjectFixture(client, {
    id: projectId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: projectId,
    canonicalPath: dir,
    displayName: 'Topology',
    fingerprint: projectId,
  })
  const env = await client.environment.create({
    data: { targetProjectId: projectId, name: 'Local', baseUrl: 'http://127.0.0.1:3119' },
  })
  const scope = { projectId }
  const read = () => client.$transaction(tx => snapshot(tx, scope))
  const claim: Decision = {
    subject: 'Access',
    property: 'SSO',
    value: 'Approved members',
    confirm: true,
    route: '/staff',
    environmentId: env.id,
    binding: 'test',
    kind: 'ASSERTION',
    sourceId: '',
    predecessor: '',
  }
  const write = (update: Partial<Decision>) =>
    client.$transaction(async tx => record(tx, scope, { ...claim, ...update }, await snapshot(tx, scope)))
  const base = (await stat(path)).size
  await write({})
  await write({ subject: ' ACCESS ' })
  const [original] = (await read()).entries
  expect(await client.projectMemoryRevision.count()).toBe(1)
  await write({ value: 'Guests' })
  const dispute = (await read()).entries
  expect(dispute.map(e => e.status)).toEqual(['DISPUTED', 'DISPUTED'])
  const guest = dispute.find(e => e.id !== original.id)!
  await write({ value: claim.value, predecessor: guest.id })
  await client.$disconnect()
  client = connect()
  const reopened = await read()
  expect(reopened.entries.find(e => e.id === guest.id)?.status).toBe('SUPERSEDED')
  const successor = reopened.entries.find(e => e.predecessor === guest.id)!
  expect(successor.status).toBe('ESTABLISHED')
  await client.projectMemoryRevision.delete({ where: { id: successor.id } })
  expect((await read()).entries.find(e => e.id === guest.id)?.fresh).toBe(false)
  await client.environment.update({ where: { id: env.id }, data: { scopeVersion: { increment: 1 } } })
  expect((await read()).entries.every(e => !e.fresh)).toBe(true)
  const times = []
  for (let i = 0; i < 7; i++) {
    const start = performance.now()
    await read()
    times.push(Math.round(performance.now() - start))
  }
  console.info('Disposable ledger', { baseBytes: base, afterBytes: (await stat(path)).size, lookupMs: times })

  await checkMessageRetention(client, projectId, claim)
}, 90000)

it('rejects credential-shaped fields and ambiguous route input before ingestion', () => {
  const valid = {
    subject: 'Access',
    property: 'Methods',
    value: 'Email and password, OAuth',
    sourceId: '',
    binding: 'snapshot',
    route: '/team',
    kind: 'ASSERTION',
    confirm: false,
    environmentId: '',
    predecessor: '',
  }
  expect(decisionSchema.safeParse(valid).success).toBe(true)
  for (const change of [
    { value: 'password: reject' },
    { property: 'access token', value: 'example' },
    { value: 'Bearer sample' },
    { route: '/team?session=abc' },
    { route: '/a/../b' },
    { account: 'forged' },
  ]) {
    expect(decisionSchema.safeParse({ ...valid, ...change }).success).toBe(false)
  }
})

async function checkMessageRetention(client: PrismaClient, projectId: string, claim: Decision) {
  const scope = { projectId, accountKey: randomUUID() }
  const conversation = await client.projectConversation.create({
    data: { targetProjectId: projectId, title: 'Turn window' },
  })
  const history = historyScope('CHATGPT', createHash('sha256').update(scope.accountKey).digest('hex'))
  const turns = Array.from({ length: 41 }, (_, i) => {
    const pair = {
      conversationId: conversation.id,
      turnId: randomUUID(),
      createdAt: new Date(1600000000000 + i * 1000),
    }
    return {
      user: { ...pair, ordinal: 2 * i + 1, id: randomUUID(), role: 'USER' as const, content: 'People ' + i },
      reply: { ...pair, ordinal: 2 * i + 2, id: randomUUID(), role: 'APPRAISE' as const, content: 'Recorded' },
    }
  })
  const insert = async (batch: typeof turns) => {
    await client.projectConversationMessage.createMany({ data: batch.flatMap(t => [t.user, t.reply]) })
    await client.chatTurn.createMany({
      data: batch.map(({ reply }) => ({
        messageId: reply.id,
        conversationId: conversation.id,
        generation: randomUUID(),
        state: 'completed',
        historyScope: history,
        expiresAt: new Date(),
      })),
    })
  }
  await insert(turns.slice(0, 1))
  const sourceId = turns[0].user.id
  await client.$transaction(async tx => record(tx, scope, { ...claim, sourceId }, await snapshot(tx, scope)))
  await insert(turns.slice(1))
  const view = await client.$transaction(tx => snapshot(tx, scope))
  expect(view.messages.some(m => m.id === sourceId)).toBe(false)
  expect(view.entries.find(e => e.sourceId === sourceId)?.fresh).toBe(true)
  await client.chatTurn.update({ where: { messageId: turns[0].reply.id }, data: { historyScope: null } })
  expect((await client.$transaction(tx => snapshot(tx, scope))).entries.find(e => e.sourceId === sourceId)?.fresh).toBe(
    false,
  )
}
