import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, onTestFinished } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { captureScope, historyScope, recentChatHistory } from '../conversation/chat-history'
import { chatJournal } from '../conversation/chat-journal'
import { appendConversationTurn } from '../conversation/conversation-service'
import { bindProjectChatTools } from '../conversation/project-chat-tools'
import { chatCaptureTools } from './chat-capture'
import { commitChatCapture, snapshot } from './ledger'

const name = 'capture_chat_facts'
const content = 'On /staff SSO is for approved members. Contractors might need a passkey.'
const claim = { subject: 'Access', property: 'SSO', value: 'approved members', kind: 'ASSERTION', route: '/staff' }
const args = (facts: object[]) => JSON.stringify({ reply: 'Check access for a member and an outsider.', facts })

it('accepts only current-message fragments in scope and offers no capture for sensitive prompts', async () => {
  const tools = bindProjectChatTools('p')
  const bind = (message: string) => chatCaptureTools(tools, message, 'source', 'account')
  for (const unsafe of [
    'token: example',
    'The temporary password for staging is Cherry-27',
    'my PIN is 4821',
    'Visitors use OAuth on /guest.',
    'Another route /staff?id=2',
  ]) {
    expect(bind(content + ' ' + unsafe).registry.definitions.some(t => t.name === name)).toBe(false)
  }
  const atlas = bind(
    'Atlas supports email and password, OAuth and SSO for organization-approved users only. Invitations may expire.',
  )
  const product = { ...claim, route: '', value: 'email and password', property: 'Local sign-in' }
  expect(await atlas.registry.execute(name, args([product]))).toMatchObject({ status: 'ok' })
  const shipping = bind('The minimum for free shipping is $175.')
  expect(await shipping.registry.execute(name, args([{ ...claim, value: '75', route: '' }]))).toEqual({
    status: 'invalid',
  })
  const negated = bind(content.replace('approved', 'unapproved'))
  expect(await negated.registry.execute(name, args([claim]))).toEqual({ status: 'invalid' })
  const turn = bind(content)
  for (const change of [
    { value: 'guests' },
    { subject: 'Cherry-27' },
    { property: 'PIN' },
    { route: '' },
    { route: '/staffing' },
    { confirm: true },
    { sourceId: 'another message' },
    { kind: 'REQUIREMENT' },
  ]) {
    expect(await turn.registry.execute(name, args([{ ...claim, ...change }]))).toEqual({ status: 'invalid' })
  }
  expect(turn.proposal()).toBeUndefined()
})

it('records deduplicated provisional facts only on winning completion and excludes them from automatic history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-capture-'))
  const path = join(dir, 'trial.db')
  await copyMigratedTestDatabase(path)
  const db = new PrismaClient({ datasourceUrl: 'file:' + path })
  onTestFinished(async () => {
    await db.$disconnect()
    await rm(dir, { recursive: true, force: true })
  })
  const project = randomUUID()
  await db.targetProject.create({
    data: {
      id: project,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'path:/synthetic',
      displayName: 'Test',
      fingerprint: 'fixture',
    },
  })
  const accountKey = randomUUID()
  const history = historyScope('CHATGPT', createHash('sha256').update(accountKey).digest('hex'))
  const tools = bindProjectChatTools(project)
  async function send(conversationId?: string) {
    const generation = randomUUID()
    const pair = await appendConversationTurn(
      {
        targetProjectId: project,
        conversationId,
        content,
        idempotencyKey: randomUUID(),
        replySelection: { provider: 'CHATGPT', model: 'gpt-6.2-sol' },
        plainProviderReply: true,
        chatGeneration: generation,
        reply: { content: 'pending' },
      },
      db,
    )
    const [user, reply] = pair.messages
    const owner = { project, conversation: pair.conversation.id, generation, messageId: reply.id }
    const capture = chatCaptureTools(tools, content, user.id, accountKey)
    const inference = { ...claim, property: 'Contractors', kind: 'INFERENCE', value: 'passkey' }
    const result = await capture.registry.execute(name, args([claim, { ...claim, property: 'sso' }, inference]))
    if (result.status !== 'ok') throw Error('Invalid fixture')
    const journal = chatJournal(
      db,
      owner,
      () => captureScope(history),
      () => commitChatCapture(project, capture.proposal()!),
    )
    await journal.dispatch()
    const complete = () =>
      journal.complete('ChatGPT reply · gpt-6.2-sol\n\n' + result.result.text, result.result.records)
    return { owner, complete, journal, user, records: result.result.records }
  }
  const cancelled = await send()
  await cancelled.journal.requestStop()
  await cancelled.journal.stopped('confirmed')
  expect(await cancelled.complete()).toBe(false)
  const first = await send()
  expect(await db.projectMemoryRevision.count()).toBe(0)
  expect(await first.complete()).toBe(true)
  expect(await first.complete()).toBe(false)
  expect(JSON.stringify(first.records)).not.toContain('approved members')
  const read = (key: string) => db.$transaction(tx => snapshot(tx, { projectId: project, accountKey: key }))
  const rows = (await read(accountKey)).entries
  expect(rows.map(r => r.kind).sort()).toEqual(['ASSERTION', 'INFERENCE'])
  for (const row of rows)
    expect(row).toMatchObject({ status: 'PROVISIONAL', mode: 'UNKNOWN', sourceId: first.user.id, fresh: true })
  expect((await read('different')).entries).toEqual([])
  const next = await send(first.owner.conversation)
  expect(await recentChatHistory(db, next.owner, 'CHATGPT', history)).toEqual([])
  await db.projectConversationMessage.update({ where: { id: first.user.id }, data: { content: 'Changed' } })
  expect((await read(accountKey)).entries.every(e => !e.fresh && !e.shareable)).toBe(true)
  await db.projectConversationMessage.delete({ where: { id: first.user.id } })
  expect(await db.projectMemoryRevision.count()).toBe(0)
}, 90000)
