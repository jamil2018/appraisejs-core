import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient, type TestRunResult } from '@prisma/client'
import { expect, it } from 'vitest'
import { formatDateTime } from '@/lib/utils'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { answerProjectRunStats } from './project-run-stats'

it('counts all recorded completions in the seven-day project window and links only its newest five', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'appraise-project-run-stats-'))
  const database = path.join(directory, 'disposable.db')
  await copyMigratedTestDatabase(database)
  const client = new PrismaClient({ datasources: { db: { url: `file:${database}` } } })
  try {
    for (const id of ['checkout', 'another']) {
      await createTargetProjectFixture(client, {
        id,
        displayName: id,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `stats:${id}`,
        canonicalPath: path.join(directory, id),
        fingerprint: `stats-${id}`,
      })
      await client.environment.create({
        data: { id: `env-${id}`, targetProjectId: id, name: 'Local', baseUrl: 'http://localhost' },
      })
    }
    const end = new Date('2026-12-01T12:00:00Z')
    const start = new Date('2026-11-24T12:00:00Z')
    const noRuns = await answerProjectRunStats('checkout', client, end)
    expect(noRuns.content).toContain('In checkout, 0 runs completed in the past 7 days')
    expect(noRuns.records).toEqual([])

    const add = (id: string, result: TestRunResult, completedAt: Date | null, targetProjectId = 'checkout') =>
      client.testRun.create({
        data: {
          id,
          name: id,
          targetProjectId,
          environmentId: `env-${targetProjectId}`,
          result,
          status: completedAt === null ? 'RUNNING' : result === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED',
          startedAt: new Date('2026-11-23T00:00:00Z'),
          completedAt,
        },
      })
    await add('lower-bound', 'PASSED', start)
    await add('upper-bound', 'FAILED', end)
    await add('a-pending', 'PENDING', end)
    await add('blocked', 'BLOCKED', end)
    await add('cancelled', 'CANCELLED', end)
    await add('passed', 'PASSED', end)
    await add('ongoing', 'PENDING', null)
    await add('too-old', 'FAILED', new Date(start.getTime() - 1))
    await add('future', 'FAILED', new Date(end.getTime() + 1))
    await add('foreign', 'FAILED', end, 'another')

    const { content, records } = await answerProjectRunStats('checkout', client, end)
    expect(content).toContain('In checkout, 6 runs completed in the past 7 days')
    expect(content).toContain(`${formatDateTime(start)} to ${formatDateTime(end)}`)
    expect(content).toContain('2 passed, 1 failed, 1 blocked, 1 cancelled, 1 pending')
    expect(content).toContain('5 most recent runs')
    expect(records.map(record => workspaceRecordHref('checkout', record))).toEqual(
      ['a-pending', 'blocked', 'cancelled', 'passed', 'upper-bound'].map(id => `/test-runs/${id}?project=checkout`),
    )
    await expect(answerProjectRunStats('missing', client, end)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
