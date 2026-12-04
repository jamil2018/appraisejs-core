import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { resolveFailureReference } from './failure-chat-references'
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
    for (const id of ['first', 'second']) {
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
          testCases: { create: { testCaseId: target.testCaseId } },
          reports: { create: { id: `report-${id}`, name: 'Saved report', targetProjectId: target.targetProjectId } },
        },
      })
      await client.qualityJourneyExecutionCycle.create({
        data: {
          id: `cycle-${id}`,
          journeyId: target.journeyId,
          targetProjectId: target.targetProjectId,
          cycleId: target.cycleId,
          preparedCapsulesJson: JSON.stringify([{ preparedCapsuleId: target.preparedRuntimeCapsuleIds[0] }]),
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
    expect(first.content).toContain('exact-attempt')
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
