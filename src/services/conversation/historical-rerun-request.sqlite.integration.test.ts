import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupedRunId } from '@/lib/quality-journey/execution-groups'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { resolveFailureReference } from './failure-chat-references'
import { answerSuiteRunRequest } from './suite-run-request'
import { answerHistoricalRerun } from './historical-rerun-request'

const review = vi.hoisted(() => vi.fn())
vi.mock('@/services/test-run/historical-rerun-service', () => ({ readHistoricalRerun: review }))

describe('historical rerun lookup in project chat', () => {
  let workspace: string
  let client: PrismaClient
  let target: Awaited<ReturnType<typeof seedPreparedJourneyExecution>>

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'chat-historical-rerun-'))
    const file = join(workspace, 'test.db')
    await copyMigratedTestDatabase(file)
    client = new PrismaClient({ datasources: { db: { url: `file:${file}?connection_limit=1` } } })
    target = await seedPreparedJourneyExecution(client, workspace, { label: 'Guest checkout' })
    const fixtureModule = await client.module.create({
      data: { name: 'Chat approval fixture', targetProjectId: target.targetProjectId },
    })
    await client.testSuite.create({
      data: {
        id: 'checkout-suite',
        name: 'Checkout suite',
        targetProjectId: target.targetProjectId,
        moduleId: fixtureModule.id,
      },
    })
    for (const id of ['first', 'second']) {
      await seedRun(client, target, id)
    }
  }, 30_000)

  async function seedRun(
    client: PrismaClient,
    target: Awaited<ReturnType<typeof seedPreparedJourneyExecution>>,
    id: string,
    sources?: { preparedCapsuleId: string; scenarioRevisionId: string; testCaseId: string }[],
  ) {
    await client.testRun.create({
      data: {
        id,
        runId: `run-${id}`,
        name: `Quality Journey ${id}`,
        environmentId: 'environment-execution',
        targetProjectId: target.targetProjectId,
        environmentSnapshotJson: '{}',
        environmentSnapshotHash: 'fixture',
        environmentSnapshotVersion: 1,
        intent: 'QUALITY_JOURNEY',
        status: 'COMPLETED',
        result: 'FAILED',
        testCases: {
          create: sources
            ? sources.map(s => ({ testCaseId: s.testCaseId }))
            : { testCaseId: target.testCaseId, ...(id === 'first' ? { testSuiteId: 'checkout-suite' } : {}) },
        },
        reports: { create: { id: `report-${id}`, name: 'Saved report', targetProjectId: target.targetProjectId } },
      },
    })
    await client.qualityJourneyExecutionCycle.create({
      data: {
        id: `cycle-${id}`,
        journeyId: target.journeyId,
        targetProjectId: target.targetProjectId,
        cycleId: target.cycleId,
        preparedCapsulesJson: JSON.stringify(sources ?? [{ preparedCapsuleId: target.preparedRuntimeCapsuleIds[0] }]),
        preparedCapsulesHash: 'fixture',
        environmentId: 'environment-execution',
        environmentSnapshotJson: '{}',
        environmentSnapshotHash: 'fixture',
        environmentSnapshotVersion: 1,
        targetFingerprint: 'fixture',
        stateHash: 'fixture',
        idempotencyKey: id,
        requestHash: 'fixture',
        status: 'COMPLETED',
        testRuns: {
          create: {
            id: `binding-${id}`,
            runId: `run-${id}`,
            testRunId: id,
            preparedCapsuleId: target.preparedRuntimeCapsuleIds[0]!,
          },
        },
      },
    })
  }

  it('requires a specific approved scenario within a shared run and targets it by case or revision', async () => {
    const file = join(workspace, 'grouped.db')
    await copyMigratedTestDatabase(file)
    const grouped = new PrismaClient({ datasources: { db: { url: `file:${file}?connection_limit=1` } } })
    try {
      const seed = await seedPreparedJourneyExecution(grouped, workspace, {
        label: 'Guest checkout',
        capsuleCount: 2,
        separateSuites: true,
      })
      const sources = seed.preparedRuntimeCapsuleIds.map((preparedCapsuleId, i) => ({
        preparedCapsuleId,
        scenarioRevisionId: 'scenario-r' + (i + 1),
        testCaseId: i ? 'case-execution-2' : seed.testCaseId,
      }))
      const testRunId = groupedRunId(seed.cycleId, sources)
      await seedRun(grouped, seed, testRunId, sources)
      const context = { kind: 'TEST_RUN', id: testRunId }
      const ambiguous = await answerHistoricalRerun(seed.targetProjectId, '', context, grouped)
      expect(ambiguous.content).toContain('Several historical checks')
      expect(ambiguous.content).toContain('scenario-r1')
      expect(ambiguous.content).toContain('scenario-r2')
      expect(ambiguous.records.map(row => row.id)).toEqual([testRunId])
      expect(review).not.toHaveBeenCalled()
      review.mockResolvedValue({
        status: 'ready',
        scenarioRevisionId: 'scenario-r2',
        scenarioTitle: 'Second',
        reviewHash: 'sha256:' + 'b'.repeat(64),
        portfolioRevision: 1,
        attemptId: 'second',
      })
      for (const query of ['case-execution-2', 'scenario-r2']) {
        const answer = await answerHistoricalRerun(seed.targetProjectId, query, context, grouped)
        expect(review.mock.lastCall?.[0]).toEqual({
          targetProjectId: seed.targetProjectId,
          testRunId,
          scenarioRevisionId: 'scenario-r2',
        })
        expect(answer.records[0]?.historicalRerun?.scenarioRevisionId).toBe('scenario-r2')
      }
      const first = await answerHistoricalRerun(
        seed.targetProjectId,
        'case-execution-2',
        { kind: 'TEST_CASE', id: seed.testCaseId },
        grouped,
      )
      expect(first.records).toEqual([])
    } finally {
      await grouped.$disconnect()
    }
  }, 30_000)

  afterAll(async () => {
    await client?.$disconnect()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })
  beforeEach(() => {
    review.mockReset()
  })

  it('keeps the precise saved run or report when it belongs to the attached Journey', async () => {
    const projectId = target.targetProjectId
    const saved = await client.projectConversation.create({
      data: {
        targetProjectId: projectId,
        title: 'Failure review',
        messages: {
          create: {
            role: 'APPRAISE',
            ordinal: 1,
            turnId: 'review-source',
            content: 'Inspect the saved report.',
            recordsJson: JSON.stringify([{ kind: 'REPORT', id: 'report-first' }]),
          },
        },
      },
    })
    expect(
      await resolveFailureReference(
        {
          projectId,
          conversationId: saved.id,
          context: { kind: 'QUALITY_JOURNEY', id: target.journeyId },
          query: '',
        },
        client,
      ),
    ).toEqual({ status: 'resolved', runId: 'first', selected: { reportId: 'report-first' } })
  })

  it('keeps repeated and interrupted requests read-only and links the exact run for scope review', async () => {
    review.mockResolvedValue({
      status: 'ready',
      scenarioTitle: 'Guest checkout',
      reviewHash: `sha256:${'a'.repeat(64)}`,
      portfolioRevision: 1,
      attemptId: 'exact-attempt',
    })
    const request = () =>
      answerHistoricalRerun(target.targetProjectId, 'guest checkout', { kind: 'REPORT', id: 'report-first' }, client)
    const [first, repeated] = await Promise.all([request(), request()])
    expect(first).toEqual(repeated)
    expect(first.records).toEqual([
      {
        kind: 'TEST_RUN',
        id: 'first',
        title: 'Review approved check · Guest checkout',
        historicalRerun: { reviewHash: `sha256:${'a'.repeat(64)}` },
      },
    ])
    expect(first.content).toContain('Allow and rerun')
    expect(review.mock.calls[0]?.[0]).toEqual({ targetProjectId: target.targetProjectId, testRunId: 'first' })
    expect(await client.qualityJourneyExecutionRerunProposal.count()).toBe(0)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    expect(await client.runtimeCapsuleExecutionAttempt.count()).toBe(0)
    expect(await client.testRun.count()).toBe(2)
  })

  it('asks which exact run when the frozen check title or attachment covers multiple attempts', async () => {
    for (const [query, context] of [
      ['Guest checkout', undefined],
      ['', { kind: 'TEST_CASE', id: target.testCaseId }],
      ['', { kind: 'QUALITY_JOURNEY', id: target.journeyId }],
    ] as const) {
      const answer = await answerHistoricalRerun(target.targetProjectId, query, context, client)
      expect(answer.content).toContain('Several historical runs match')
      expect(answer.records.map(record => record.id)).toEqual(['first', 'second'])
    }
    expect(review).not.toHaveBeenCalled()
  })

  it('hands a saved suite to the exact prior-run review and leaves approval and execution untouched', async () => {
    const targetProjectId = target.targetProjectId
    const testCaseId = target.testCaseId
    const suite = await client.testSuite.findUniqueOrThrow({ where: { id: 'checkout-suite' } })
    const conversation = await client.projectConversation.create({
      data: { targetProjectId, title: 'Suite follow-up' },
    })
    await client.projectConversationMessage.create({
      data: {
        id: 'suite-created:fixture',
        conversationId: conversation.id,
        ordinal: 1,
        role: 'APPRAISE',
        turnId: 'suite-created:fixture',
        content: 'Created checkout suite.',
        recordsJson: JSON.stringify([{ kind: 'TEST_SUITE', id: suite.id, title: suite.name }]),
      },
    })
    const environment = await client.environment.findUniqueOrThrow({ where: { id: 'environment-execution' } })
    const request = () => answerSuiteRunRequest(targetProjectId, conversation.id, environment.name, false, client)
    const empty = await request()
    expect(empty.content).toContain('has no saved scenarios')
    expect(empty.records).toEqual([{ kind: 'TEST_SUITE', id: suite.id, title: 'Open suite to add scenarios' }])
    await client.testSuite.update({ where: { id: suite.id }, data: { testCases: { connect: { id: testCaseId } } } })
    const steps = {
      create: {
        order: 1,
        label: 'Open the shop',
        gherkinStep: 'Given the shop is open',
        icon: 'NAVIGATION' as const,
        invocationJson: '{}',
      },
    }
    await client.testCase.update({ where: { id: testCaseId }, data: { steps } })
    expect((await request()).records).toEqual([
      { kind: 'TEST_SUITE', id: suite.id, title: suite.name, savedRun: { environmentId: environment.id } },
    ])
    review.mockResolvedValue({
      status: 'ready',
      scenarioTitle: 'Guest checkout',
      reviewHash: `sha256:${'b'.repeat(64)}`,
      portfolioRevision: 1,
      attemptId: 'exact-attempt',
    })
    expect((await request()).records).toEqual([
      {
        kind: 'TEST_RUN',
        id: 'first',
        title: 'Review approved check · Guest checkout',
        historicalRerun: { reviewHash: `sha256:${'b'.repeat(64)}` },
      },
    ])
    expect(
      (await answerSuiteRunRequest('other-project', conversation.id, environment.name, false, client)).records,
    ).toEqual([])
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    expect(await client.runtimeCapsuleExecutionAttempt.count()).toBe(0)
  })

  it('never broadens a foreign context, missing name, literal wildcard, or context/name conflict', async () => {
    for (const [project, query, context] of [
      ['other-project', 'run-first', undefined],
      [target.targetProjectId, 'run-first', { kind: 'TEST_RUN', id: 'second' }],
      [target.targetProjectId, 'Guest checkout', { kind: 'REPORT', id: 'unknown' }],
      [target.targetProjectId, '%', undefined],
      [target.targetProjectId, '', undefined],
    ] as const) {
      expect((await answerHistoricalRerun(project, query, context, client)).records).toEqual([])
    }
    expect(review).not.toHaveBeenCalled()
  })

  it('reports a missing approval or already-started successor from the canonical review', async () => {
    review.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'started', successorRunId: 'successor' })
    const unavailable = await answerHistoricalRerun(target.targetProjectId, 'run-first', undefined, client)
    const started = await answerHistoricalRerun(target.targetProjectId, '', { kind: 'TEST_RUN', id: 'first' }, client)
    expect(unavailable.content).toContain('unavailable')
    expect(started.content).toContain('already has a rerun')
    expect(started.records).toEqual([{ kind: 'TEST_RUN', id: 'first', title: 'Open historical run' }])
    expect(await client.qualityJourneyExecutionRerunProposal.count()).toBe(0)
  })
})
