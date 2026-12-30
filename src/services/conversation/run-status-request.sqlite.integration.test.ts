import { formatDateTime } from '@/lib/utils'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import * as evidence from '@/services/test-run/run-evidence-summary-service'
import { answerRunStatus } from './run-status-request'

describe('current run status from project chat', () => {
  let dir: string
  let client: PrismaClient
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'appraise-chat-run-status-'))
    const db = join(dir, 'test.db')
    await copyMigratedTestDatabase(db)
    client = new PrismaClient({ datasources: { db: { url: `file:${db}?connection_limit=1` } } })
    for (const project of ['checkouts', 'other']) {
      await createTargetProjectFixture(client, {
        id: project,
        kind: 'LOCAL_WORKSPACE',
        displayName: project,
        canonicalIdentity: project,
        fingerprint: project,
      })
      await client.environment.create({
        data: { id: `env-${project}`, name: 'Fixture', targetProjectId: project, baseUrl: 'http://127.0.0.1' },
      })
    }
    const rows = [
      ['queued', 'Check cart', 'QUEUED', 'checkouts'],
      ['claimed', 'Check cart', 'RUNNING', 'checkouts'],
      ['missing', 'Missing evidence', 'COMPLETED', 'checkouts'],
      ['finished', 'Checkout assertion', 'COMPLETED', 'checkouts'],
      ['foreign', 'Out of scope', 'COMPLETED', 'other'],
    ] as const
    for (const [id, name, status, project] of rows) {
      await client.testRun.create({
        data: {
          id,
          runId: `run-${id}`,
          name,
          targetProjectId: project,
          environmentId: `env-${project}`,
          status,
          result: status === 'COMPLETED' ? 'FAILED' : 'PENDING',
          evidenceHealth: id === 'finished' || id === 'foreign' ? 'valid' : 'invalid_missing_report',
        },
      })
    }
    await client.runtimeCapsule.create({
      data: {
        id: 'capsule',
        testRunId: 'claimed',
        targetProjectId: 'checkouts',
        validationHash: 'fixture',
        capsuleHash: 'fixture',
        manifestHash: 'fixture',
        manifestJson: '{}',
        storagePath: dir,
      },
    })
    await client.runtimeCapsuleExecutionAttempt.create({
      data: {
        id: 'attempt',
        capsuleId: 'capsule',
        testRunId: 'claimed',
        state: 'STARTING',
        ownerToken: 'private-test-owner',
        receiptHash: 'fixture',
        preflightResultHash: 'fixture',
        preflightCheckedAt: new Date(),
        preflightResultJson: '{}',
      },
    })
    await client.report.create({
      data: { id: 'report', testRunId: 'finished', targetProjectId: 'checkouts', name: 'Checkout report' },
    })
  }, 30_000)
  afterAll(async () => {
    await client?.$disconnect()
    if (dir) await rm(dir, { recursive: true, force: true })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const read = (query: string, context?: { kind: string; id: string }) =>
    answerRunStatus('checkouts', query, context, client)

  it.each([
    [
      'run-queued',
      'Run status: queued. Recorded result: pending. Evidence is pending. No execution attempt is recorded. Runner start is unconfirmed.',
      'queued',
    ],
    [
      'run-claimed',
      'Run status: running. Recorded result: pending. Evidence is pending. The execution attempt was recorded as starting. The runner has been claimed. Runner start is unconfirmed. Browser start has not been observed.',
      'claimed',
    ],
    ['Missing evidence', 'Recorded result: failed. Report evidence is unavailable.', 'missing'],
  ])('distinguishes %s from its scoped records', async (query, message, id) => {
    const diagnostic = vi.spyOn(evidence, 'summarizeRunEvidence')
    const result = await read(query)
    expect(result.content).toContain(message)
    expect(result.content).toMatch(/Checked \d\d\/\d\d\/\d{4}, \d\d:\d\d [AP]M\.$/)
    expect(result.content).not.toContain('private-test-owner')
    expect(result.records).toEqual([expect.objectContaining({ kind: 'TEST_RUN', id })])
    expect(diagnostic).toHaveBeenCalledTimes(id === 'missing' ? 1 : 0)
  })

  it('links the exact failed run and its saved report when current evidence verifies', async () => {
    const diagnostic = vi.spyOn(evidence, 'summarizeRunEvidence').mockResolvedValueOnce({
      status: 'COMPLETED',
      result: 'FAILED',
      evidenceHealth: 'valid',
    } as evidence.RunEvidenceSummary)
    const result = await read('', { kind: 'TEST_RUN', id: 'finished' })
    expect(result.content).toContain(
      'Recorded result: failed. The current report is readable and matches the saved run selection.',
    )
    expect(result.records).toEqual([
      { kind: 'TEST_RUN', id: 'finished', title: 'Open run · Checkout assertion' },
      { kind: 'REPORT', id: 'report', title: 'Open report' },
    ])
    const [runId, , , scope] = diagnostic.mock.calls[0]!
    expect(runId).toBe('run-finished')
    expect(scope).toEqual({ id: 'finished', targetProjectId: 'checkouts' })
    expect(await client.runtimeCapsuleExecutionAttempt.count()).toBe(1)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
  })

  it('rechecks a previously valid source with the canonical reader and preserves its recorded failure when bytes are missing', async () => {
    const result = await read('run-finished')
    expect(result.content).toContain('Recorded result: failed. Report evidence is unavailable.')
    expect(await client.testRun.findUniqueOrThrow({ where: { id: 'finished' } })).toMatchObject({
      result: 'FAILED',
      evidenceHealth: 'valid',
    })
    await expect(
      evidence.summarizeRunEvidence('run-foreign', client, undefined, { id: 'foreign', targetProjectId: 'checkouts' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('does not combine a newer diagnostic with an older stored state', async () => {
    vi.spyOn(evidence, 'summarizeRunEvidence').mockResolvedValueOnce({
      status: 'RUNNING',
      result: 'PENDING',
      evidenceHealth: 'valid',
    } as evidence.RunEvidenceSummary)
    expect((await read('run-finished')).content).toContain('The run changed while evidence was being checked.')
  })

  it('preserves the lifecycle and recorded result when evidence checks fail', async () => {
    vi.spyOn(evidence, 'summarizeRunEvidence').mockRejectedValueOnce(new Error('diagnostic unavailable'))
    const answer = await read('run-finished')
    expect(answer.content).toContain(
      'Run status: completed. Recorded result: failed. Current report evidence could not be verified.',
    )
    expect(answer.content).toContain('No execution attempt is recorded. Runner start is unconfirmed.')
    expect(answer.records[0].id).toBe('finished')
  })

  it('identifies the observed runner start separately from browser launch', async () => {
    const startedAt = new Date('2026-01-02T04:10:00Z')
    await client.runtimeCapsuleExecutionAttempt.update({
      where: { id: 'attempt' },
      data: { state: 'RUNNING', startedAt },
    })
    try {
      const answer = await read('run-claimed')
      expect(answer.content).toContain(
        `The execution attempt was recorded as running. Runner start was recorded at ${formatDateTime('2026-01-02T04:10:00.000Z')}.`,
      )
      expect(answer.content).not.toContain('Browser')
    } finally {
      await client.runtimeCapsuleExecutionAttempt.update({
        where: { id: 'attempt' },
        data: { state: 'STARTING', startedAt: null },
      })
    }
  })

  it('clarifies ambiguous, absent, foreign, and conflicting references before any diagnostic read', async () => {
    const diagnostic = vi.spyOn(evidence, 'summarizeRunEvidence')
    const matches = await read('Check cart')
    expect(matches.content).toContain('Several runs match')
    expect(matches.records.map(record => record.id).sort()).toEqual(['claimed', 'queued'])
    expect(matches.records.map(record => record.title)).toEqual(Array(2).fill('Check cart · not finished'))
    for (const [query, context] of [
      ['', undefined],
      ['Out of scope', undefined],
      ['run-foreign', undefined],
      ['', { kind: 'TEST_RUN', id: 'foreign' }],
      ['run-finished', { kind: 'TEST_RUN', id: 'queued' }],
      ['run-finished', { kind: 'REPORT', id: 'foreign-report' }],
      ['cart', undefined],
    ] as const)
      expect((await read(query, context)).records).toEqual([])
    expect(diagnostic).not.toHaveBeenCalled()
  })
})
