import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'

import { readDashboardMetricCounts } from '@/lib/metrics/metric-calculator'
import {
  getEntityMetrics,
  getProjectRunOutcomes,
  getTestSuiteExecutionData,
} from '@/services/dashboard/dashboard-service'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { moduleReportWhere, moduleRunWhere, requireExecutionModule } from './module-execution-scope'

it('isolates module history and Dashboard totals across projects with duplicate names', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-module-scope-'))
  const database = join(directory, 'scope.db')
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  const projectA = 'module-scope-a'
  const projectB = 'module-scope-b'
  const now = new Date()
  try {
    await copyMigratedTestDatabase(database)
    for (const id of [projectA, projectB]) {
      await createTargetProjectFixture(client, {
        id,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'scope:' + id,
        fingerprint: id,
        displayName: id,
      })
    }
    const primary = await client.module.create({ data: { name: 'Checkout', targetProjectId: projectA } })
    const shared = await client.module.create({ data: { name: 'Payments', targetProjectId: projectA } })
    const empty = await client.module.create({ data: { name: 'Empty', targetProjectId: projectA } })
    const foreign = await client.module.create({ data: { name: 'Checkout', targetProjectId: projectB } })
    const archived = await client.module.create({
      data: { name: 'Archived', targetProjectId: projectA, archivedAt: now },
    })
    const primarySuite = await client.testSuite.create({
      data: { name: 'Smoke A', moduleId: primary.id, targetProjectId: projectA },
    })
    const sharedSuite = await client.testSuite.create({
      data: { name: 'Payments A', moduleId: shared.id, targetProjectId: projectA },
    })
    const foreignSuite = await client.testSuite.create({
      data: { name: 'Smoke B', moduleId: foreign.id, targetProjectId: projectB },
    })

    const common = await client.testCase.create({
      data: {
        title: 'Card',
        description: '',
        targetProjectId: projectA,
        TestSuite: { connect: [{ id: primarySuite.id }, { id: sharedSuite.id }] },
      },
    })
    const other = await client.testCase.create({
      data: {
        title: 'Card',
        description: '',
        targetProjectId: projectB,
        TestSuite: { connect: { id: foreignSuite.id } },
      },
    })
    const envA = await client.environment.create({
      data: { name: 'Local', baseUrl: 'https://a.invalid', targetProjectId: projectA },
    })
    const envB = await client.environment.create({
      data: { name: 'Local', baseUrl: 'https://b.invalid', targetProjectId: projectB },
    })
    async function recordRun(
      name: string,
      projectId: string,
      environmentId: string,
      testCaseId: string,
      suites: (string | null)[],
    ) {
      const result = projectId === projectA ? 'FAILED' : 'PASSED'
      const run = await client.testRun.create({
        data: {
          name,
          targetProjectId: projectId,
          environmentId,
          completedAt: now,
          status: 'COMPLETED',
          result,
          testCases: { create: suites.map(testSuiteId => ({ testSuiteId, testCaseId, result })) },
        },
        include: { testCases: true },
      })
      const report = await client.report.create({
        data: {
          name,
          targetProjectId: projectId,
          testRunId: run.id,
          testCases: {
            create: run.testCases.map(test => ({ testCaseId, duration: '0', testRunTestCaseId: test.id })),
          },
        },
      })
      return { run, report }
    }
    const recorded = await recordRun('Recorded', projectA, envA.id, common.id, [primarySuite.id])
    const mixed = await recordRun('Mixed', projectA, envA.id, common.id, [primarySuite.id, sharedSuite.id])
    const suiteLess = await recordRun('Suite-less', projectA, envA.id, common.id, [null])
    const outside = await recordRun('Outside', projectB, envB.id, other.id, [foreignSuite.id])

    async function expectHistory(project: string, module: string, entries: (typeof recorded)[]) {
      const runs = await client.testRun.findMany({ where: moduleRunWhere(project, module) })
      const reports = await client.report.findMany({ where: moduleReportWhere(project, module) })
      expect(runs.map(row => row.id).sort()).toEqual(entries.map(entry => entry.run.id).sort())
      expect(reports.map(row => row.id).sort()).toEqual(entries.map(entry => entry.report.id).sort())
    }
    await expectHistory(projectA, primary.id, [recorded, mixed, suiteLess])
    await expectHistory(projectA, shared.id, [mixed, suiteLess])
    await expectHistory(projectA, empty.id, [])
    await expectHistory(projectA, foreign.id, [])
    await expectHistory(projectB, foreign.id, [outside])
    const notFound = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' }
    await expect(requireExecutionModule(projectB, primary.id, client)).rejects.toMatchObject(notFound)
    await expect(requireExecutionModule(projectA, archived.id, client)).rejects.toMatchObject(notFound)
    await expect(requireExecutionModule(projectA, ['invalid'], client)).rejects.toMatchObject(notFound)

    const outcomes = (targetProjectId: string) =>
      getProjectRunOutcomes({ targetProjectId, from: new Date(0), through: now }, client)
    const dashboardA = await outcomes(projectA)
    const dashboardB = await outcomes(projectB)
    expect(dashboardA).toMatchObject({ projectName: projectA, total: 3, counts: { FAILED: 3, PASSED: 0 } })
    expect(dashboardB).toMatchObject({ projectName: projectB, total: 1, counts: { FAILED: 0, PASSED: 1 } })
    expect(dashboardB.recent).toEqual([{ id: outside.run.id, name: 'Outside' }])
    expect(await outcomes(projectA)).toEqual(dashboardA)
    expect(await getEntityMetrics(projectA, client)).toMatchObject({ completedTestRunsCount: 3, testSuitesCount: 2 })
    expect(await getEntityMetrics(projectB, client)).toMatchObject({ completedTestRunsCount: 1, testSuitesCount: 1 })
    expect(await readDashboardMetricCounts(projectA, client)).toMatchObject({ failedRecentRunsCount: 3 })
    expect(await readDashboardMetricCounts(projectB, client)).toMatchObject({ failedRecentRunsCount: 0 })
    expect(await getTestSuiteExecutionData(projectB, client)).toEqual([
      { feature: 'Smoke B', passed: 1, failed: 0, cancelled: 0, unknown: 0, total: 1 },
    ])
    expect(await client.dashboardMetrics.count({ where: { targetProjectId: { in: [projectA, projectB] } } })).toBe(0)
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
