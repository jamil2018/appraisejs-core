import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { readLiveRunProgress } from '@/lib/test-run/run-progress'

const scenario = (i: number) => ({
  name: 'case ' + i,
  id: 'case-' + i,
  line: i + 1,
  type: 'scenario',
  keyword: 'Scenario',
  description: '',
  tags: [{ name: '@benchmark', line: 1 }],
  before: [{ result: { status: 'passed', duration: 30 } }],
  steps: Array.from({ length: 10 }, (_, line) => ({
    name: 'step ' + line,
    line,
    keyword: 'Given ',
    result: { status: 'passed', duration: 100 },
  })),
})
const report = JSON.stringify([
  {
    name: 'Feature',
    keyword: 'Feature',
    uri: 'test.feature',
    line: 1,
    description: '',
    tags: [],
    elements: Array.from({ length: 50 }, (_, i) => scenario(i)),
  },
])
vi.mock('@/services/test-run/test-run-artifact-context', () => ({
  createTestRunArtifactContext: () => ({}),
  createTestRunArtifactAccess: () => ({}),
  readTestRunArtifactText: async () => report,
}))

const benchmark = process.env.APPRAISE_PERF === '1'
it('measures disposable suite, report and progress workloads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'appraise-perf-'))
  const url = 'file:' + join(root, 'perf.db')
  const db = new PrismaClient({ datasourceUrl: url, log: [{ level: 'query', emit: 'event' }] })
  let queries = 0
  db.$on('query', () => queries++)
  const targetProjectId = 'perf'
  try {
    execFileSync(process.execPath, ['e2e/apply-migrations.mjs'], { env: { ...process.env, DATABASE_URL: url } })
    vi.doMock('@/config/db-config', () => ({ default: db }))
    const { listTestSuites } = await import('@/services/test-suite/test-suite-service')
    const { listTestSuiteTestCases } = await import('@/services/test-run/test-run-service')
    const { storeReportFromFileService } = await import('@/services/report/report-service')
    await db.targetProject.create({
      data: {
        id: targetProjectId,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'perf',
        displayName: 'perf',
        fingerprint: 'perf',
      },
    })
    const { id: moduleId } = await db.module.create({ data: { name: 'bench', targetProjectId } })
    for (let i = 0; i < 100; i++) {
      const name = 'ts_' + i
      await db.testSuite.create({
        data: {
          name,
          moduleId,
          targetProjectId,
          tags: { create: { name, tagExpression: '@' + name, type: 'IDENTIFIER', targetProjectId } },
        },
      })
    }
    const run = await db.testRun.create({
      data: {
        name: 'bench',
        targetProject: { connect: { id: targetProjectId } },
        environment: { create: { name: 'perf', baseUrl: 'https://example.invalid', targetProjectId } },
      },
    })
    // The run lookup and artifact boundary are synthetic. Persist all report rows through SQLite.
    vi.spyOn(db.testRun, 'findUnique').mockResolvedValue({ ...run, testCases: [], runtimeCapsule: {} } as typeof run)
    async function measure(label: string, fn: () => unknown) {
      const samples = []
      for (let i = 0; i < (benchmark ? 11 : 1); i++) {
        queries = 0
        const start = performance.now()
        await fn()
        if (i) samples.push(+(performance.now() - start).toFixed(3))
      }
      samples.sort((a, b) => a - b)
      if (benchmark)
        console.log(JSON.stringify({ label, queries, median: (samples[4] + samples[5]) / 2, p95: samples[9], samples }))
      if (label === 'report') expect(queries).toBeLessThan(30)
      if (label === 'suite' || label === 'form') expect(queries).toBeLessThan(15)
    }
    await measure('suite', async () => expect(await listTestSuites(targetProjectId)).toHaveLength(100))
    await measure('form', async () => expect(await listTestSuiteTestCases(targetProjectId)).toHaveLength(100))
    await measure('report', async () =>
      expect(await storeReportFromFileService(run.runId, 'synthetic', db)).toMatchObject({ success: true }),
    )
    const reports = benchmark ? 11 : 1
    expect(await db.reportStep.count()).toBe(reports * 500)
    expect(await db.reportScenarioTag.count()).toBe(reports * 50)
    const scenarioId = (await db.reportScenario.findFirstOrThrow()).id
    const rows = await db.reportStep.findMany({ where: { reportScenarioId: scenarioId }, orderBy: { order: 'asc' } })
    expect(rows.map(row => row.name)).toEqual(scenario(0).steps.map(step => step.name))
    const plan = await db.$queryRaw<
      Array<{ detail: string }>
    >`EXPLAIN QUERY PLAN SELECT * FROM ReportStep WHERE reportScenarioId=${scenarioId}`
    expect(plan[0].detail).toContain('ReportStep_reportScenarioId_idx')
    await db.$executeRawUnsafe(
      'CREATE TRIGGER fail_step BEFORE INSERT ON ReportStep WHEN (SELECT COUNT(*) FROM ReportStep) >= ' +
        (reports * 500 + 250) +
        " BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
    )
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await storeReportFromFileService(run.runId, 'synthetic', db)).toMatchObject({
        success: false,
        reason: 'storage_failed',
      })
    } finally {
      log.mockRestore()
    }
    expect(await db.report.count()).toBe(reports)
    expect(await db.reportScenario.count()).toBe(reports * 50)
    expect(await db.reportStep.count()).toBe(reports * 500)
    for (const size of [1000, 20000]) {
      const lines = Array.from({ length: size }, (_, i) =>
        i % 10
          ? 'output'
          : JSON.stringify({
              event: 'appraise.runtime.step/v1',
              data: {
                caseId: 'case',
                suiteId: 'suite',
                attemptId: 'one',
                index: 0,
                total: 1,
                title: 'case',
                label: 'step',
                status: 'PASSED',
              },
            }),
      )
      await measure('progress' + size, () => expect(readLiveRunProgress(lines).size).toBe(1))
    }
  } finally {
    await db.$disconnect()
    rmSync(root, { recursive: true, force: true })
  }
}, 120000)
