import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { createQualityJourney } from '@/services/coordinator/quality-journey-service'
import { appendJourneyNote, openJourneyConversation } from './journey-conversation-thread-storage'
import { answerRecentFailures, resolveFailureReference } from './failure-chat-references'

let client: PrismaClient
let directory: string
const projectId = 'checkout'
const runRef = (id: string) => ({ kind: 'TEST_RUN', id, title: 'untrusted saved label' })
const reportRef = (id: string, reportStepId?: string) => ({
  kind: 'REPORT',
  id,
  reportStepId,
  title: 'untrusted saved label',
})
const saved = async (...turns: Array<{ attachment?: unknown; answer?: unknown[] }>) => {
  const chat = await client.projectConversation.create({ data: { targetProjectId: projectId, title: 'Scratch' } })
  let ordinal = 1
  for (const turn of turns) {
    const turnId = randomUUID()
    await client.projectConversationMessage.create({
      data: {
        conversationId: chat.id,
        ordinal: ordinal++,
        role: 'USER',
        turnId,
        content: 'Why did run foreign fail?',
        contextJson: JSON.stringify(turn.attachment),
      },
    })
    if (turn.answer)
      await client.projectConversationMessage.create({
        data: {
          conversationId: chat.id,
          ordinal: ordinal++,
          role: 'APPRAISE',
          turnId,
          content: 'Run foreign /reports/foreign',
          recordsJson: turn.answer.length ? JSON.stringify(turn.answer) : null,
        },
      })
  }
  return chat.id
}
const resolve = (input: Partial<Parameters<typeof resolveFailureReference>[0]>) =>
  resolveFailureReference({ projectId, query: '', ...input }, client)

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-chat-references-'))
  const database = join(directory, 'test.db')
  await copyMigratedTestDatabase(database)
  client = new PrismaClient({ datasources: { db: { url: `file:${database}?connection_limit=1` } } })
  for (const id of [projectId, 'other']) {
    await createTargetProjectFixture(client, {
      id,
      kind: 'LOCAL_WORKSPACE',
      displayName: id,
      fingerprint: id,
      canonicalIdentity: id,
    })
    await client.environment.create({
      data: { id: 'env-' + id, targetProjectId: id, name: 'Local', baseUrl: 'http://localhost' },
    })
  }
  for (const [id, name, project, date] of [
    ['a', 'Checkout', projectId, new Date()],
    ['b', 'Checkout', projectId, new Date()],
    ['old', 'Old checkout', projectId, new Date('2020-01-01')],
    ['future', 'future', projectId, new Date('2100-01-01')],
    ['foreign', 'Foreign-only name', 'other', new Date()],
  ] as const) {
    await client.testRun.create({
      data: {
        id,
        name,
        targetProjectId: project,
        runId: 'run-' + id,
        environmentId: 'env-' + project,
        completedAt: date,
        status: 'COMPLETED',
        result: 'FAILED',
      },
    })
    await client.report.create({
      data: {
        id: 'report-' + id,
        name: 'Report ' + id,
        testRunId: id,
        targetProjectId: project,
        features: {
          create: {
            name: 'Checkout',
            uri: 'fixture',
            line: 1,
            keyword: 'Feature',
            scenarios: {
              create: {
                name: 'Buy',
                line: 2,
                keyword: 'Scenario',
                type: 'scenario',
                cucumberId: id,
                steps: {
                  create: ['step', 'also', 'hidden', 'passed'].map((label, order) => ({
                    id: label + '-' + id,
                    name: label + ' ' + id,
                    keyword: 'THEN' as const,
                    order,
                    status: label === 'passed' ? ('PASSED' as const) : ('FAILED' as const),
                    hidden: label === 'hidden',
                    duration: '1',
                  })),
                },
              },
            },
          },
        },
      },
    })
  }
}, 30000)
afterAll(async () => {
  await client?.$disconnect()
  if (directory) await rm(directory, { recursive: true, force: true })
})

it('lists recent failures from the selected project and resolves a specific visible failed step', async () => {
  await expect(answerRecentFailures('', client)).rejects.toThrow()
  await expect(resolve({ projectId: '', query: 'run-a' })).rejects.toThrow()
  const answer = await answerRecentFailures(projectId, client)
  expect(answer.records.map(r => r.id).sort()).toEqual(['a', 'b'])
  expect(await resolve({ query: 'Checkout' })).toMatchObject({
    status: 'clarify',
    reply: { records: [{ id: 'a' }, { id: 'b' }] },
  })
  expect(await resolve({ query: 'step-b', context: runRef('a') })).toEqual({
    status: 'resolved',
    runId: 'b',
    selected: { reportId: 'report-b', reportStepId: 'step-b' },
  })
  expect(await resolve({ query: 'run-b', context: runRef('a') })).toEqual({ status: 'resolved', runId: 'b' })
  for (const query of ['step-foreign', 'run-foreign', 'report-foreign', 'passed-b', 'hidden-b', 'missing'])
    expect(await resolve({ query, context: runRef('a') })).toMatchObject({ status: 'clarify', reply: { records: [] } })
})

it('revalidates persisted evidence relationships and collapses only consistent run, report and step links', async () => {
  const conversationId = await saved({ answer: [runRef('a'), reportRef('report-a'), reportRef('report-a', 'step-a')] })
  const expected = { status: 'resolved', runId: 'a', selected: { reportId: 'report-a', reportStepId: 'step-a' } }
  expect(await resolve({ conversationId })).toEqual(expected)
  expect(await resolve({ conversationId, projectId: 'other', query: 'run-foreign' })).toMatchObject({
    status: 'clarify',
    reply: { records: [] },
  })
  const oldContext = await saved({ attachment: runRef('b'), answer: [reportRef('report-a', 'step-a')] })
  expect(await resolve({ conversationId: oldContext })).toEqual(expected)
  expect(await resolve({ conversationId, context: reportRef('report-b', 'step-b') })).toMatchObject({
    status: 'resolved',
    runId: 'b',
  })
  const user = await saved({ attachment: reportRef('report-b', 'step-b') })
  expect(await resolve({ conversationId: user })).toMatchObject({
    status: 'resolved',
    runId: 'b',
    selected: { reportStepId: 'step-b' },
  })
  for (const bad of [
    reportRef('report-b', 'step-a'),
    reportRef('report-a', 'hidden-a'),
    runRef('foreign'),
    runRef('deleted'),
  ]) {
    const stale = await saved({ answer: [runRef('a')] }, { answer: [runRef('a'), bad] })
    expect(await resolve({ conversationId: stale })).toMatchObject({ status: 'clarify', reply: { records: [] } })
  }
})

it('honors an empty lookup or competing choices as a selection boundary', async () => {
  // Even an ID collision cannot turn a collection link into a selected run.
  const collection = await saved({ answer: [runRef('b')] }, { answer: [{ ...runRef('a'), destination: 'list' }] })
  expect(await resolve({ conversationId: collection })).toMatchObject({ status: 'clarify', reply: { records: [] } })
  const empty = await saved({ answer: [runRef('a')] }, { attachment: runRef('a'), answer: [] })
  expect(await resolve({ conversationId: empty })).toMatchObject({
    status: 'clarify',
    reply: { records: [] },
  })
  const choices = await saved(
    { answer: [runRef('a')] },
    { answer: [reportRef('report-b', 'step-b'), reportRef('report-b', 'also-b')] },
  )
  const result = await resolve({ conversationId: choices })
  expect(result).toMatchObject({
    status: 'clarify',
    reply: {
      records: [
        { id: 'report-b', reportStepId: 'step-b' },
        { id: 'report-b', reportStepId: 'also-b' },
      ],
    },
  })
  expect(JSON.stringify(result)).not.toContain('untrusted saved label')
  const none = await saved({})
  expect(await resolve({ conversationId: none })).toMatchObject({ status: 'clarify', reply: { records: [] } })
})

it('keeps explicit run, report and step IDs in their own record kinds and honors a new attachment after a miss', async () => {
  await client.testRun.update({ where: { id: 'old' }, data: { name: 'step-b' } })
  expect(await resolve({ query: 'step-b', queryKind: 'TEST_RUN' })).toEqual({ status: 'resolved', runId: 'old' })
  expect(await resolve({ query: 'step-b', queryKind: 'REPORT_STEP' })).toEqual({
    status: 'resolved',
    runId: 'b',
    selected: { reportId: 'report-b', reportStepId: 'step-b' },
  })
  expect(await resolve({ query: 'step-b', queryKind: 'REPORT' })).toMatchObject({
    status: 'clarify',
    reply: { records: [] },
  })
  const conversationId = await saved({ attachment: runRef('b'), answer: [] })
  expect(await resolve({ conversationId, context: runRef('b') })).toEqual({ status: 'resolved', runId: 'b' })
  expect(await resolve({ conversationId, rerunSource: true, context: runRef('b') })).toEqual({
    status: 'resolved',
    runId: 'b',
  })
})

it('requires a saved scoped rerun marker and rejects unrelated later results', async () => {
  const marker = { ...runRef('a'), historicalRerun: { reviewHash: 'sha256:' + 'a'.repeat(64) } }
  const read = (conversationId: string) => resolve({ conversationId, rerunSource: true })
  expect(await read(await saved({ answer: [marker] }))).toEqual({ status: 'resolved', runId: 'a' })
  for (const answer of [[], [runRef('b')], [reportRef('report-b', 'step-b'), reportRef('report-b', 'also-b')]]) {
    expect(await read(await saved({ answer: [marker] }, { answer }))).toMatchObject({ status: 'clarify' })
  }
  expect(await read(await saved({ answer: [runRef('a')] }))).toMatchObject({ status: 'clarify' })
  expect(await read(await saved({ answer: [marker, { ...marker, id: 'b' }] }))).toMatchObject({ status: 'clarify' })
})

it('does not take an unrelated saved failure as the attached Journey’s check', async () => {
  const { journey } = await createQualityJourney(
    {
      targetProjectId: projectId,
      idempotencyKey: 'different-journey',
      requirement: { objective: 'Verify a different check' },
    },
    client,
  )
  const context = { kind: 'QUALITY_JOURNEY', id: journey.journeyId }
  const conversationId = await saved({ answer: [reportRef('report-a', 'step-a')] })
  expect(await resolve({ conversationId, context })).toMatchObject({ status: 'clarify', reply: { records: [] } })
  const card = await saved({
    answer: [{ ...runRef('a'), historicalRerun: { reviewHash: 'sha256:' + 'a'.repeat(64) } }],
  })
  expect(await resolve({ conversationId: card, context, rerunSource: true })).toMatchObject({ status: 'clarify' })
  expect(await resolve({ conversationId, context, query: 'step-a', queryKind: 'REPORT_STEP' })).toEqual({
    status: 'resolved',
    runId: 'a',
    selected: { reportId: 'report-a', reportStepId: 'step-a' },
  })
})

it('answers in a Journey’s own chat from the run that just failed, without an attachment or an ID', async () => {
  const seed = await seedPreparedJourneyExecution(client, directory, { label: 'Order number', capsuleCount: 2 })
  const { journeyId, targetProjectId, cycleId } = seed
  const capsules = seed.preparedRuntimeCapsuleIds
  const context = { kind: 'QUALITY_JOURNEY', id: journeyId }
  const conversationId = await openJourneyConversation({ journeyId, targetProjectId }, client)
  const why = () => resolve({ projectId: targetProjectId, conversationId, context })
  const execute = async (cycle: string, minutes: number, runs: Record<string, 'PASSED' | 'FAILED' | 'PENDING'>) => {
    const at = new Date(Date.now() + minutes * 60_000)
    await client.qualityJourneyExecutionCycle.create({
      data: {
        id: cycle,
        journeyId,
        targetProjectId,
        cycleId,
        preparedCapsulesJson: JSON.stringify(capsules.map(preparedCapsuleId => ({ preparedCapsuleId }))),
        preparedCapsulesHash: cycle,
        environmentId: 'environment-execution',
        environmentSnapshotJson: '{}',
        environmentSnapshotHash: 'fixture',
        environmentSnapshotVersion: 1,
        targetFingerprint: cycle,
        stateHash: cycle,
        idempotencyKey: cycle,
        requestHash: cycle,
        startedAt: at,
      },
    })
    for (const [index, [id, result]] of Object.entries(runs).entries()) {
      const finished = result !== 'PENDING'
      await client.testRun.create({
        data: {
          id,
          name: id,
          runId: id,
          intent: 'QUALITY_JOURNEY',
          environmentSnapshotJson: '{}',
          environmentSnapshotHash: 'fixture',
          environmentSnapshotVersion: 1,
          targetProjectId,
          environmentId: 'environment-execution',
          status: finished ? 'COMPLETED' : 'QUEUED',
          result,
          completedAt: finished ? at : null,
        },
      })
      await client.qualityJourneyExecutionTestRun.create({
        data: {
          id: 'link-' + id,
          executionCycleId: cycle,
          preparedCapsuleId: capsules[index]!,
          testRunId: id,
          runId: id,
        },
      })
    }
  }
  const answered = async (ordinal: number, records: unknown[], minutes: number) =>
    client.projectConversationMessage.create({
      data: {
        conversationId,
        ordinal,
        role: 'APPRAISE',
        turnId: randomUUID(),
        content: 'Saved answer',
        recordsJson: JSON.stringify(records),
        createdAt: new Date(Date.now() + minutes * 60_000),
      },
    })

  expect(await why()).toMatchObject({ status: 'clarify', reply: { content: expect.stringContaining('no test runs') } })
  await execute('first', -10, { 'order-1': 'FAILED', 'cart-1': 'PASSED' })
  expect(await why()).toEqual({ status: 'resolved', runId: 'order-1' })

  // A rerun that waits for permission has not failed yet.
  await execute('second', 10, { 'order-2': 'PENDING' })
  expect(await why()).toEqual({ status: 'resolved', runId: 'order-1' })

  // A follow-up stays on the run it is about, whatever Appraise adds in between.
  await answered(100, [runRef('cart-1')], -5)
  await appendJourneyNote({ journeyId, targetProjectId }, { key: 'k', content: 'Reviewing' }, client)
  expect(await why()).toEqual({ status: 'resolved', runId: 'cart-1' })

  // A newer failure replaces the run an earlier answer was about.
  await client.testRun.update({
    where: { id: 'order-2' },
    data: { status: 'COMPLETED', result: 'FAILED', completedAt: new Date(Date.now() + 11 * 60_000) },
  })
  expect(await why()).toEqual({ status: 'resolved', runId: 'order-2' })

  await execute('third', 20, { 'order-3': 'PASSED' })
  expect(await why()).toMatchObject({
    status: 'clarify',
    reply: { content: expect.stringContaining('Nothing failed'), records: [{ id: 'order-3' }] },
  })

  await execute('fourth', 30, { 'order-4': 'FAILED', 'cart-4': 'FAILED' })
  const several = await why()
  expect(several).toMatchObject({
    status: 'clarify',
    failedRunIds: expect.arrayContaining(['cart-4', 'order-4']),
    reply: { records: [{ id: 'cart-4' }, { id: 'order-4' }] },
  })
  expect(JSON.stringify(several)).toContain('Journey test run · ')
})
