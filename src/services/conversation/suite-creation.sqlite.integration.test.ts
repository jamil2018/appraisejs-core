import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { appendConversationTurn } from './conversation-service'
import { answerSuiteCreation, readSuiteOffer, confirmSuiteOffer } from './suite-creation'

it('creates a reviewed suite once from its scoped saved offer, using the edited fields', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-suite-offer-'))
  const database = path.join(directory, 'suite.db')
  await copyMigratedTestDatabase(database)
  const db = new PrismaClient({ datasources: { db: { url: `file:${database}` } } })
  try {
    for (const id of ['a', 'b']) {
      await createTargetProjectFixture(db, {
        id,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `path:${directory}/${id}`,
        canonicalPath: `${directory}/${id}`,
        fingerprint: id,
        displayName: id,
      })
      await db.module.create({ data: { id: `module-${id}`, targetProjectId: id, name: 'Checkout' } })
    }
    const name = 'Checkout & refund'
    const { messages, conversation } = await appendConversationTurn(
      {
        targetProjectId: 'a',
        content: `Create a test suite named "${name}"`,
        idempotencyKey: randomUUID(),
        reply: answerSuiteCreation('a', name),
      },
      db,
    )
    const scope = { targetProjectId: 'a', conversationId: conversation.id, messageId: messages[1].id }
    const offer = messages[1].records[0]
    expect(offer.suitePrefill).toEqual({ name })
    expect(workspaceRecordHref('a', offer, scope)).toBe(
      `/test-suites/create?fromChat=${conversation.id}&offer=${scope.messageId}&project=a`,
    )
    expect((await readSuiteOffer(scope, db)).receipt).toBeNull()
    const input = { name: 'Checkout API', moduleId: 'module-a' }
    for (const field of ['targetProjectId', 'conversationId', 'messageId']) {
      const malformed = { ...scope, [field]: undefined }
      await expect(confirmSuiteOffer(malformed, input, db)).rejects.toMatchObject({ code: 'VALIDATION' })
    }
    await expect(confirmSuiteOffer({ ...scope, messageId: 'invalid' }, input, db)).rejects.toMatchObject({
      code: 'VALIDATION',
    })
    await expect(confirmSuiteOffer({ ...scope, targetProjectId: 'b' }, input, db)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(confirmSuiteOffer({ ...scope, messageId: messages[0].id }, input, db)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(confirmSuiteOffer(scope, { ...input, moduleId: 'module-b' }, db)).rejects.toThrow()
    await db.module.update({ where: { id: 'module-a' }, data: { archivedAt: new Date() } })
    await expect(confirmSuiteOffer(scope, input, db)).rejects.toThrow()
    expect(await db.testSuite.count()).toBe(0)
    expect((await readSuiteOffer(scope, db)).receipt).toBeNull()
    await db.module.update({ where: { id: 'module-a' }, data: { archivedAt: null } })
    await Promise.all([confirmSuiteOffer(scope, input, db), confirmSuiteOffer(scope, input, db)])
    await expect(confirmSuiteOffer(scope, { ...input, name: 'Different suite' }, db)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    const suites = await db.testSuite.findMany()
    expect(suites).toHaveLength(1)
    expect(suites[0]).toMatchObject({ targetProjectId: 'a', ...input })
    expect(
      JSON.parse(
        (
          await db.projectConversationMessage.findFirstOrThrow({
            where: { conversationId: conversation.id, ordinal: 3 },
          })
        ).recordsJson!,
      ),
    ).toEqual([{ kind: 'TEST_SUITE', id: suites[0].id, title: input.name }])
    const unnamed = await appendConversationTurn(
      {
        targetProjectId: 'a',
        conversationId: conversation.id,
        content: 'Create a test suite',
        reply: answerSuiteCreation('a'),
        idempotencyKey: randomUUID(),
      },
      db,
    )
    const unnamedScope = { ...scope, messageId: unnamed.messages[1].id }
    expect((await readSuiteOffer(unnamedScope, db)).prefill).toEqual({})
    const blankForm = { ...input, name: '' }
    await expect(confirmSuiteOffer(unnamedScope, blankForm, db)).rejects.toMatchObject({ code: 'VALIDATION' })
    const unnamedInput = { ...input, name: 'Named in the form' }
    await confirmSuiteOffer(unnamedScope, unnamedInput, db)
    await confirmSuiteOffer(unnamedScope, unnamedInput, db)
    expect(await db.testSuite.count()).toBe(2)
    expect(
      workspaceRecordHref(
        'a',
        { kind: 'TEST_SUITE', destination: 'create', id: 'a', title: 'Create test suite' },
        unnamedScope,
      ),
    ).toBe('/test-suites/create?project=a')
    expect(await db.testRun.count()).toBe(0)
  } finally {
    await db.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
