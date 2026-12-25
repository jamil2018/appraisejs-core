import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PrismaClient } from '@prisma/client'
import { it, expect } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { answerFeatureResults, featureResultsRequest } from './feature-results'

it('keeps compound or comparative requests available for provider interpretation', () => {
  expect(featureResultsRequest('Show the latest results for password reset')).toBe('password reset')
  expect(featureResultsRequest('Check the latest results for login and rerun the failures')).toBeUndefined()
  expect(featureResultsRequest('Compare the latest results for search with last week')).toBeUndefined()
})

it('groups a Journey cycle, scopes failures to the feature and follows later pending runs', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chat-results-'))
  const file = join(workspace, 'fixture.db')
  await copyMigratedTestDatabase(file)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + file + '?connection_limit=1' } } })
  try {
    const target = await seedPreparedJourneyExecution(client, workspace, {
      label: 'Saved filters',
      capsuleCount: 2,
      separateSuites: true,
    })
    const { targetProjectId } = target
    const read = (term: string) => answerFeatureResults(targetProjectId, term, '', client)
    await client.module.update({ where: { id: 'module-execution' }, data: { name: 'Advanced Search' } })
    const create = (id: string, day: number, result: 'FAILED' | 'PASSED' | 'PENDING', name = 'Quality Journey') =>
      client.testRun.create({
        data: {
          id,
          runId: 'run-' + id,
          intent: 'QUALITY_JOURNEY',
          environmentSnapshotJson: '{}',
          environmentSnapshotHash: 'fixture',
          environmentSnapshotVersion: 1,
          name,
          targetProjectId,
          environmentId: 'environment-execution',
          startedAt: new Date(Date.UTC(2026, 1, day)),
          result,
          status: result === 'PENDING' ? 'RUNNING' : 'COMPLETED',
          testCases: {
            create: [
              {
                testCaseId: target.testCaseId,
                testSuiteId: 'suite-execution',
                result: result === 'PENDING' ? 'UNTESTED' : result,
              },
              { testCaseId: 'case-execution-2', result: 'FAILED' },
            ],
          },
        },
      })
    const id = 'first'
    await create(id, 1, 'FAILED')
    await create('second', 2, 'PASSED')
    await client.qualityJourneyExecutionCycle.create({
      data: {
        id: `cycle-${id}`,
        journeyId: target.journeyId,
        targetProjectId: target.targetProjectId,
        cycleId: target.cycleId,
        preparedCapsulesJson: JSON.stringify(
          target.preparedRuntimeCapsuleIds.map(preparedCapsuleId => ({ preparedCapsuleId })),
        ),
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
    await client.qualityJourneyExecutionTestRun.create({
      data: {
        id: 'binding-second',
        testRunId: 'second',
        runId: 'run-second',
        executionCycleId: 'cycle-first',
        preparedCapsuleId: target.preparedRuntimeCapsuleIds[1]!,
      },
    })
    await client.testRun.create({
      data: {
        targetProjectId,
        environmentId: 'environment-execution',
        name: 'Research',
        startedAt: new Date(Date.UTC(2026, 1, 3)),
      },
    })
    const answer = await read('search')
    expect(answer.content).toContain('1 passed, 1 failed, 0 untested')
    expect(answer.content).toContain('Saved filters')
    expect(answer.records.map(r => r.id)).toEqual([target.journeyId, 'second', 'first'])
    expect((await read('Saved filters')).content).toContain('2 runs')
    expect((await read('Billing')).records).toEqual([])
    const row = await client.testRunTestCase.findFirstOrThrow({
      where: { testRunId: id, testCaseId: target.testCaseId },
    })
    await client.report.create({
      data: {
        id: 'report',
        targetProjectId,
        testRunId: id,
        name: 'Regression',
        features: {
          create: {
            name: 'Saved views',
            uri: 'fixture',
            keyword: 'Feature',
            line: 1,
            scenarios: {
              create: {
                id: 'scenario',
                name: 'Restore defaults',
                keyword: 'Scenario',
                line: 2,
                type: 'scenario',
                cucumberId: 'fixture',
                steps: {
                  create: {
                    id: 'failed-step',
                    name: 'Private step text',
                    order: 1,
                    keyword: 'THEN',
                    duration: '1',
                    status: 'FAILED',
                    errorMessage: 'Private log',
                  },
                },
              },
            },
          },
        },
      },
    })
    await client.reportTestCase.create({
      data: {
        reportId: 'report',
        testCaseId: row.testCaseId,
        testRunTestCaseId: row.id,
        reportScenarioId: 'scenario',
        duration: '1',
      },
    })
    const linked = await read('Saved views')
    expect(linked.records).toContainEqual(
      expect.objectContaining({ kind: 'REPORT', id: 'report', reportStepId: 'failed-step' }),
    )
    expect(linked.content).toContain('failed THEN step')
    expect(JSON.stringify(linked)).not.toContain('Private')
    await create('newer', 4, 'PENDING')
    expect((await read('Advanced Search')).content).toContain('RUNNING')
    expect((await read('Advanced Search')).records.map(r => r.id)).toEqual(['newer'])
  } finally {
    await client.$disconnect()
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)
