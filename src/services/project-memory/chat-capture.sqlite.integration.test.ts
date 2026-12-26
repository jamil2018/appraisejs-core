import { execFileSync } from 'node:child_process'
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
import { commitChatCapture, snapshot, record, reconcile } from './ledger'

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
    'Embedded /staff:private',
    'Another page /support:',
  ]) {
    expect(bind(content + ' ' + unsafe).registry.definitions.some(t => t.name === name)).toBe(false)
  }
  const atlas = bind(
    'Atlas supports email and password, OAuth and SSO for organization-approved users only. Invitations may expire.',
  )
  const product = { ...claim, route: '', value: 'email and password', property: 'Local sign-in' }
  expect(await atlas.registry.execute(name, args([product]))).toMatchObject({ status: 'ok' })
  const changed = bind('Updated /staff: approved members now need an invitation.')
  expect(
    await changed.registry.execute(
      name,
      args([
        {
          ...claim,
          value: 'approved members now need an invitation.',
          relation: 'CORRECTION',
          anchor: 'approved members',
        },
      ]),
    ),
  ).toMatchObject({ status: 'ok' })
  const shipping = bind('The minimum for free shipping is $175.')
  await shipping.registry.execute(name, args([{ ...claim, value: '75', route: '' }]))
  expect(shipping.proposal()?.facts).toEqual([])
  const negated = bind(content.replace('approved', 'unapproved'))
  await negated.registry.execute(name, args([claim]))
  expect(negated.proposal()?.facts).toEqual([])
  for (const change of [
    { value: 'guests' },
    { subject: 'Cherry-27' },
    { property: 'PIN' },
    { route: '' },
    { route: '/staffing' },
    { relation: 'EXCEPTION', anchor: 'Contractors' },
    { relation: 'CORRECTION', anchor: 'unrelated' },
    { confirm: true },
    { sourceId: 'another message' },
    { kind: 'REQUIREMENT' },
  ]) {
    const turn = bind(content)
    await turn.registry.execute(name, args([{ ...claim, ...change }]))
    expect(turn.proposal()?.facts).toEqual([])
  }
})

async function chatFixture() {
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
  async function send(conversationId?: string, message = content, facts?: object[]) {
    const generation = randomUUID()
    const pair = await appendConversationTurn(
      {
        targetProjectId: project,
        conversationId,
        content: message,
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
    const capture = chatCaptureTools(tools, message, user.id, accountKey)
    const inference = { ...claim, property: 'Contractors', kind: 'INFERENCE', value: 'passkey' }
    const result = await capture.registry.execute(
      name,
      args(facts ?? [claim, { ...claim, property: 'sso' }, inference]),
    )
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
  return { db, send, project, accountKey, history, path }
}

it('records deduplicated provisional facts only on winning completion and excludes them from automatic history', async () => {
  const { db, send, project, accountKey, history } = await chatFixture()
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

it('holds only the exact account and scope, and fails closed when correction evidence is revoked', async () => {
  const { db, send, project, accountKey } = await chatFixture()
  const scope = { projectId: project, accountKey }
  const env = await db.environment.create({
    data: { targetProjectId: project, name: 'Preview', baseUrl: 'http://127.0.0.1:3500' },
  })
  const initial = await send(undefined, content, [claim])
  await initial.complete()
  const read = () => db.$transaction(tx => snapshot(tx, scope))
  const [original] = (await read()).entries
  const confirmation = {
    ...claim,
    kind: 'ASSERTION' as const,
    sourceId: initial.user.id,
    binding: 'fixture',
    confirm: true,
    predecessor: '',
    environmentId: '',
  }
  await db.$transaction(async tx => {
    const view = await snapshot(tx, scope)
    await record(tx, scope, { ...confirmation, predecessor: original.id }, view)
    await record(tx, scope, { ...confirmation, environmentId: env.id }, view)
    await record(tx, scope, { ...confirmation, route: '/members' }, view)
  })
  const value = 'approved members require a security key'
  const update = await send(undefined, 'Now on /staff: ' + value + '.', [
    { ...claim, value, subject: 'Members', property: 'Key', anchor: 'approved members', relation: 'EXCEPTION' },
  ])
  await update.complete()
  const state = await read()
  expect(state.entries.filter(e => e.status === 'ESTABLISHED' && e.shareable)).toHaveLength(2)
  const prior = state.entries.find(e => e.reviews)!
  expect(prior).toMatchObject({
    environmentId: '',
    route: '/staff',
    shareable: false,
    status: 'DISPUTED',
    mode: 'DIRECT',
  })
  expect(await db.$transaction(tx => snapshot(tx, { projectId: project, accountKey: 'other' }))).toMatchObject({
    entries: [],
  })
  const input = {
    priorId: prior.id,
    candidateId: prior.reviews![0].candidateId,
    binding: 'fixture',
    choice: 'replace' as const,
  }
  const replace = (candidateId: string) =>
    db.$transaction(async tx => reconcile(tx, scope, { ...input, candidateId }, await snapshot(tx, scope)))
  await expect(replace(original.id)).rejects.toThrow()
  await db.chatTurn.update({ where: { messageId: update.owner.messageId }, data: { historyScope: null } })
  await expect(replace(input.candidateId)).rejects.toThrow()
  expect((await read()).entries.find(e => e.id === prior.id)).toMatchObject({ shareable: false, status: 'DISPUTED' })
  const edge = await db.projectMemoryRevision.findFirstOrThrow({ where: { kind: 'EXCEPTION' } })
  expect(edge).toMatchObject({
    route: '',
    subject: null,
    property: null,
    value: null,
    sourceId: prior.id,
    revision: input.candidateId,
  })
}, 90000)

it('rechecks clipped assertions against their source, without promoting uncertainty or losing an older review', async () => {
  const { db, send, project, accountKey } = await chatFixture()
  const scope = { projectId: project, accountKey }
  const read = () => db.$transaction(tx => snapshot(tx, scope))
  const first = 'On /staff, account owners receive weekly summaries.'
  const item = { ...claim, subject: 'Owner', property: 'Digest', value: 'weekly summaries' }
  const source = await send(undefined, first, [item])
  await source.complete()
  const [proposal] = (await read()).entries
  await db.$transaction(async tx =>
    record(
      tx,
      scope,
      {
        ...item,
        kind: 'ASSERTION',
        sourceId: source.user.id,
        binding: 'fixture',
        confirm: true,
        predecessor: proposal.id,
        environmentId: '',
      },
      await snapshot(tx, scope),
    ),
  )
  const active = async () => (await read()).entries.find(e => e.mode === 'DIRECT')!
  for (const msg of [first, 'On /staff, do account owners receive weekly summaries?']) {
    await (await send(undefined, msg, [])).complete()
    expect(await active()).toMatchObject({ status: 'ESTABLISHED', shareable: true })
  }
  const uncertain = 'account owners might stop receiving weekly summaries'
  await (
    await send(undefined, 'On /staff, ' + uncertain + '.', [{ ...item, value: uncertain, kind: 'INFERENCE' }])
  ).complete()
  const old = await active()
  expect(old).toMatchObject({ status: 'DISPUTED', shareable: false, reviews: [{ relation: 'UNVERIFIED' }] })
  const decide = (choice: 'replace' | 'keep') =>
    db.$transaction(async tx =>
      reconcile(
        tx,
        scope,
        { priorId: old.id, candidateId: old.reviews![0].candidateId, binding: 'fixture', choice },
        await snapshot(tx, scope),
      ),
    )
  await expect(decide('replace')).rejects.toThrow()
  await decide('keep')
  expect(await active()).toMatchObject({ status: 'ESTABLISHED', shareable: true })
  const alternate = 'account owners receive only monthly summaries'
  await (
    await send(undefined, 'On /staff, ' + alternate + '.', [
      {
        ...item,
        subject: 'Email',
        property: 'Frequency',
        relation: 'CORRECTION',
        value: alternate,
        anchor: 'only monthly summaries',
      },
    ])
  ).complete()
  const pending = await active()
  expect(pending).toMatchObject({ status: 'DISPUTED', shareable: false, reviews: [{ relation: 'POSSIBLE_CHANGE' }] })
  await db.$transaction(async tx =>
    reconcile(
      tx,
      scope,
      { priorId: old.id, candidateId: pending.reviews![0].candidateId, binding: 'fixture', choice: 'keep' },
      await snapshot(tx, scope),
    ),
  )
  const revised = 'On /staff, account owners no longer receive weekly summaries.'
  const correction = await send(undefined, revised, [{ ...item, value: 'invented quote' }])
  await correction.complete()
  for (let i = 0; i < 41; i++) await (await send(undefined, 'On /staff, guests can enroll.', [])).complete()
  expect((await read()).messages.some(m => m.id === correction.user.id)).toBe(false)
  expect(await active()).toMatchObject({
    status: 'DISPUTED',
    shareable: false,
    reviews: [{ relation: 'RECHECK', recovery: { sourceId: correction.user.id, value: revised } }],
  })
  await db.projectConversationMessage.delete({ where: { id: correction.user.id } })
  expect((await active()).reviews![0].recovery).toBeUndefined()
  expect(await active()).toMatchObject({ status: 'DISPUTED', shareable: false })
}, 90000)

it('keeps confirmed evidence usable at the budget, holds a skipped correction and blocks active claim 401', async () => {
  const { db, send, project, accountKey } = await chatFixture()
  const scope = { projectId: project, accountKey }
  const read = () => db.$transaction(tx => snapshot(tx, scope))
  const membership = 'On /staff, approved members need invitations. Contractors might need a passkey.'
  const initial = await send(undefined, membership, [claim])
  await initial.complete()
  const [proposal] = (await read()).entries
  const decision = {
    ...claim,
    kind: 'ASSERTION' as const,
    sourceId: initial.user.id,
    binding: 'fixture',
    confirm: true,
    predecessor: proposal.id,
    environmentId: '',
  }
  // Simulate a valid source outside the recent picker. Re-fetch only the
  // linked eligible message and verify its original revision before promotion.
  await db.$transaction(async tx => record(tx, scope, decision, { ...(await snapshot(tx, scope)), messages: [] }))
  const independent = { ...decision, sourceId: '', predecessor: '', route: '/settings' }
  await db.$transaction(
    async tx => {
      const view = await snapshot(tx, scope)
      for (let i = 0; i < 398; i++) await record(tx, scope, { ...independent, property: 'Field ' + i }, view)
    },
    { timeout: 60000 },
  )
  const nearly = await send(undefined, membership, [claim, { ...claim, kind: 'INFERENCE', value: 'passkey' }])
  await nearly.complete()
  const full = await read()
  expect(full).toMatchObject({ limited: false, atCapacity: true })
  expect(full.entries.filter(e => e.sourceId === nearly.user.id)).toHaveLength(1)
  expect(full.entries.find(e => e.mode === 'DIRECT' && e.route === '/staff')).toMatchObject({
    status: 'ESTABLISHED',
    shareable: true,
  })
  await expect(
    db.$transaction(async tx => record(tx, scope, { ...independent, property: 'overflow' }, await snapshot(tx, scope))),
  ).rejects.toThrow()
  const value = 'approved members now need a security key'
  const mutation = await send(undefined, 'Now on /staff: ' + value + '.', [
    { ...claim, value, relation: 'CORRECTION', anchor: 'approved members' },
  ])
  expect(await mutation.complete()).toBe(true)
  const held = await read()
  expect(held.entries.filter(e => e.status !== 'SUPERSEDED')).toHaveLength(400)
  expect(held.entries.find(e => e.reviews)).toMatchObject({
    status: 'DISPUTED',
    shareable: false,
    reviews: [{ relation: 'CAPACITY' }],
  })
  expect(held.entries.filter(e => e.route === '/settings' && e.shareable)).toHaveLength(398)
  const previous = held.entries.find(e => e.reviews)!
  const input = {
    choice: 'replace' as const,
    binding: 'fixture',
    priorId: previous.id,
    candidateId: previous.reviews![0].candidateId,
  }
  const replace = () => db.$transaction(async tx => reconcile(tx, scope, input, await snapshot(tx, scope)))
  await replace()
  const replaced = await read()
  expect(replaced.atCapacity).toBe(true)
  expect(replaced.entries.find(e => e.predecessor === previous.id)).toMatchObject({
    status: 'DISPUTED',
    sourceId: mutation.user.id,
  })
  expect(replaced.entries.find(e => e.id === previous.id)?.status).toBe('SUPERSEDED')
  // The independently supplied duplicate from the nearly full turn has no
  // retirement link. Resolving one assertion cannot silently erase it too.
  const duplicate = replaced.entries.find(e => e.sourceId === nearly.user.id)!
  expect(duplicate.status).toBe('DISPUTED')
  await db.projectMemoryRevision.delete({ where: { id: duplicate.id } })
  expect((await read()).entries.find(e => e.predecessor === previous.id)?.status).toBe('ESTABLISHED')
}, 90000)

it('backfills a reviewed alias outside the first page and never revives a forgotten predecessor', async () => {
  const { db, send, project, accountKey, path } = await chatFixture()
  const scope = { projectId: project, accountKey }
  const read = (before?: string) => db.$transaction(tx => snapshot(tx, scope, false, before))
  const first = await send(undefined, content, [claim])
  await first.complete()
  const initial = (await read()).entries[0]
  const decision = {
    ...claim,
    kind: 'ASSERTION' as const,
    confirm: true,
    environmentId: '',
    sourceId: first.user.id,
    binding: 'local',
    predecessor: initial.id,
  }
  const direct = await db.$transaction(async tx => record(tx, scope, decision, await snapshot(tx, scope)))
  const value = 'approved members require a security key'
  const correction = await send(undefined, 'Now on /staff: ' + value + '.', [
    { ...claim, value, subject: 'Members', property: 'Key', anchor: 'approved members', relation: 'EXCEPTION' },
  ])
  await correction.complete()
  const held = (await read()).entries.find(e => e.id === direct)!
  const candidateId = held.reviews![0].candidateId
  await db.$transaction(async tx =>
    reconcile(
      tx,
      scope,
      { priorId: direct, candidateId, choice: 'replace', binding: 'local' },
      await snapshot(tx, scope),
    ),
  )
  const successor = (await read()).entries.find(e => e.predecessor === direct)!
  const filler = { ...decision, sourceId: '', route: '/other', predecessor: '' }
  await db.$transaction(
    async tx => {
      let predecessor = ''
      for (let i = 0; i <= 42; i++)
        predecessor = await record(
          tx,
          scope,
          { ...filler, predecessor, value: 'Stage ' + i },
          await snapshot(tx, scope),
        )
    },
    { timeout: 60000 },
  )
  // Reconstruct the exact pre-migration state in this disposable database.
  await db.$disconnect()
  execFileSync(process.execPath, [
    '-e',
    `const db=new(require('node:sqlite').DatabaseSync)(process.argv[1])
    db.exec("DROP INDEX memory_review_source; DROP TABLE ProjectMemoryClaim; DELETE FROM _prisma_migrations WHERE migration_name='20261227133000_memory_claim_window'");db.close()`,
    path,
  ])
  execFileSync(process.execPath, ['e2e/apply-migrations.mjs'], {
    env: { ...process.env, DATABASE_URL: 'file:' + path },
  })
  const migrated = await read()
  expect(migrated.entries.find(e => e.id === successor.id)?.alias).toEqual({ subject: 'Members', property: 'Key' })
  expect(migrated.entries.some(e => e.id === candidateId)).toBe(false)
  const history = await read(migrated.older!)
  expect(history.entries).toHaveLength(5)
  expect(history.entries.find(e => e.id === candidateId)).toMatchObject({
    successor: successor.id,
    status: 'SUPERSEDED',
    shareable: false,
  })
  await expect(
    db.$transaction(tx => snapshot(tx, { projectId: project, accountKey: 'other' }, false, candidateId)),
  ).rejects.toThrow()
  await db.projectMemoryRevision.delete({ where: { id: candidateId } })
  expect((await read()).entries.find(e => e.id === successor.id)?.alias).toBeUndefined()
  await db.projectMemoryRevision.delete({ where: { id: successor.id } })
  expect((await read(migrated.older!)).entries.find(e => e.id === direct)).toMatchObject({
    fresh: false,
    shareable: false,
  })
  await db.projectMemoryRevision.delete({ where: { id: direct } })
  await expect(db.$transaction(async tx => record(tx, scope, decision, await snapshot(tx, scope)))).rejects.toThrow(
    'Revision already retired',
  )
  expect((await read()).entries.filter(e => e.fresh)).toHaveLength(1)
}, 90000)
