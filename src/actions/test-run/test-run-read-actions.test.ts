import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ db: null as PrismaClient | null, cookie: '', target: '' }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy(
    {},
    {
      get(_target, key) {
        if (!fixture.db) throw new Error('No isolated database')
        const value = Reflect.get(fixture.db, key, fixture.db)
        return typeof value === 'function' ? value.bind(fixture.db) : value
      },
    },
  ),
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'appraise-active-project' && fixture.cookie ? { value: fixture.cookie } : undefined,
  }),
  headers: async () => ({ get: (name: string) => (name === 'x-appraise-request-target' ? fixture.target : null) }),
}))

import { registerTargetProject } from '@/services/target-project/target-project-service'
import { createModule } from '@/services/module/module-service'
import { createTestSuiteFromInput } from '@/services/test-suite/test-suite-service'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { getRunningTestRunsCount } from '@/services/dashboard/dashboard-service'
import {
  getTestRunByIdOrThrow,
  isTestRunNameTaken,
  listTestRuns,
  listTestSuiteTestCases,
} from '@/services/test-run/test-run-service'
import { readTestRunStatus, readTestRunStatuses } from '@/services/test-run/test-run-status-service'
import { getRunningTestRunsCountAction } from '../dashboard/dashboard-actions'
import {
  getAllTestRunsAction,
  getTestRunByIdAction,
  getAllTestSuiteTestCasesAction,
  getTestRunLogsAction,
  checkTraceViewerStatusAction,
  checkTestRunNameUniqueAction,
} from './test-run-actions'
import { getTestRunStatusAction, getTestRunStatusesAction } from './test-run-status-actions'

it('isolated real resolver read action matrix', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'appraise-test-run-read-'))
  const url = `file:${path.join(directory, 'fresh.db')}`
  execFileSync(process.execPath, [path.join(process.cwd(), 'scripts/migrate-compatible.mjs')], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
    timeout: 60_000,
  })
  const db = new PrismaClient({ datasources: { db: { url } } })
  fixture.db = db
  const results: Record<string, unknown> = {}
  const record = async (name: string, f: () => Promise<unknown>) => {
    const response = await f()
    results[name] = response
    return response as { status: number; success: boolean; data?: unknown }
  }
  const arrayIds = (data: unknown) => (data as { id: string }[]).map(row => row.id)
  const pageIds = (data: unknown) => arrayIds((data as { items: unknown }).items)
  try {
    const a = await registerTargetProject({ path: process.cwd(), displayName: 'Run read A' }, db)
    const otherPath = path.join(directory, 'other')
    mkdirSync(otherPath)
    const b = await registerTargetProject({ path: otherPath, displayName: 'Run read B' }, db)
    const envA = await db.environment.create({
      data: { name: 'Environment A', baseUrl: 'http://127.0.0.1:1', targetProjectId: a.id },
    })
    const envB = await db.environment.create({
      data: { name: 'Environment B', baseUrl: 'http://127.0.0.1:1', targetProjectId: b.id },
    })
    const runA = await db.testRun.create({
      data: { name: 'Run A', targetProjectId: a.id, environmentId: envA.id, status: 'RUNNING' },
    })
    const runB = await db.testRun.create({
      data: { name: 'Run B', targetProjectId: b.id, environmentId: envB.id, status: 'RUNNING' },
    })
    const moduleA = await createModule({ name: 'Module A', parentId: ROOT_MODULE_UUID }, a.id)
    const moduleB = await createModule({ name: 'Module B', parentId: ROOT_MODULE_UUID }, b.id)
    const suiteA = await createTestSuiteFromInput({ name: 'Suite A', moduleId: moduleA.id }, a.id)
    const suiteB = await createTestSuiteFromInput({ name: 'Suite B', moduleId: moduleB.id }, b.id)
    const caseA = await db.testCase.create({ data: { title: 'Case A', description: '', targetProjectId: a.id } })
    const runCaseA = await db.testRunTestCase.create({
      data: { testRunId: runA.id, testCaseId: caseA.id, testSuiteId: suiteA.id },
    })
    fixture.cookie = a.id
    expect(await getRunningTestRunsCount(a.id)).toBe(1)
    expect((await listTestRuns(a.id)).items.map(x => x.id)).toContain(runA.id)
    expect((await listTestRuns(a.id)).items.map(x => x.id)).not.toContain(runB.id)
    expect((await getTestRunByIdOrThrow(runA.id, a.id)).id).toBe(runA.id)
    await expect(getTestRunByIdOrThrow(runB.id, a.id)).rejects.toMatchObject({ statusCode: 404 })
    expect((await listTestSuiteTestCases(a.id)).map(x => x.id)).toContain(suiteA.id)
    expect((await listTestSuiteTestCases(a.id)).map(x => x.id)).not.toContain(suiteB.id)
    expect(await isTestRunNameTaken('Run B', a.id)).toBe(false)
    expect((await readTestRunStatus(runA.id, a.id)).id).toBe(runA.id)
    await expect(readTestRunStatus(runB.id, a.id)).rejects.toMatchObject({ statusCode: 404 })
    expect((await readTestRunStatuses([runA.id, runB.id], a.id)).map(x => x.id)).toEqual([runA.id])

    const count = await record('ACT-021 positive', () => getRunningTestRunsCountAction(a.id))
    expect(count).toMatchObject({ status: 200, success: true, data: 1 })
    const list = await record('ACT-112 positive', () => getAllTestRunsAction(undefined, undefined, a.id))
    expect(list).toMatchObject({ status: 200, success: true })
    expect(pageIds(list.data)).toEqual([runA.id])
    expect(await record('ACT-113 positive', () => getTestRunByIdAction(runA.id, a.id))).toMatchObject({
      status: 200,
      success: true,
      data: { id: runA.id },
    })
    const suites = await record('ACT-115 positive', () => getAllTestSuiteTestCasesAction(a.id))
    expect(suites).toMatchObject({ status: 200, success: true })
    expect(arrayIds(suites.data)).toEqual([suiteA.id])
    expect(await record('ACT-121 positive', () => checkTestRunNameUniqueAction('Run B'))).toMatchObject({
      status: 200,
      success: true,
      data: { isUnique: true },
    })
    expect(await record('ACT-122 positive', () => getTestRunStatusAction(runA.id, a.id))).toMatchObject({
      status: 200,
      success: true,
      data: { id: runA.id },
    })
    expect(
      await record('ACT-118 positive inactive', () => checkTraceViewerStatusAction(runA.runId, runCaseA.id)),
    ).toMatchObject({ status: 200, success: true, data: { isRunning: false } })
    expect(await record('ACT-123 positive', () => getTestRunStatusesAction([runA.id, runB.id], a.id))).toMatchObject({
      status: 200,
      success: true,
    })
    expect(arrayIds((results['ACT-123 positive'] as { data: unknown }).data)).toEqual([runA.id])

    for (const [name, fn] of [
      ['ACT-113 foreign', () => getTestRunByIdAction(runB.id, a.id)],
      ['ACT-113 stale', () => getTestRunByIdAction(randomUUID(), a.id)],
      ['ACT-116 foreign', () => getTestRunLogsAction(runB.id, a.id)],
      ['ACT-118 foreign', () => checkTraceViewerStatusAction(runB.runId, randomUUID())],
      ['ACT-122 foreign', () => getTestRunStatusAction(runB.id, a.id)],
      ['ACT-122 stale', () => getTestRunStatusAction(randomUUID(), a.id)],
    ] as const) {
      const response = await record(name, fn)
      expect.soft(response).toMatchObject({ success: false, status: 404 })
    }
    const statuses = await record('ACT-123 foreign filtered', () => getTestRunStatusesAction([runA.id, runB.id], a.id))
    expect(statuses).toMatchObject({ status: 200, success: true })
    expect(arrayIds(statuses.data)).toEqual([runA.id])
    expect(await getTestRunStatusesAction([''], a.id)).toMatchObject({ status: 400, success: false })
    expect(
      await getTestRunStatusesAction(
        Array.from({ length: 101 }, () => runA.id),
        a.id,
      ),
    ).toMatchObject({
      status: 400,
      success: false,
    })
    expect(await getTestRunStatusesAction([runA.id], randomUUID())).toMatchObject({ status: 400, success: false })
    expect(await checkTraceViewerStatusAction(randomUUID(), runCaseA.id)).toMatchObject({
      status: 404,
      success: false,
    })
    fixture.cookie = randomUUID()
    expect(await checkTraceViewerStatusAction(runA.runId, runCaseA.id)).toMatchObject({
      status: 400,
      success: false,
    })
    fixture.cookie = a.id
    fixture.target = `/test-runs?project=${b.id}`
    expect(await checkTestRunNameUniqueAction('Run B')).toMatchObject({
      status: 200,
      success: true,
      data: { isUnique: false },
    })
    expect(await checkTestRunNameUniqueAction('Run A')).toMatchObject({
      status: 200,
      success: true,
      data: { isUnique: true },
    })
    for (const [name, fn] of [
      ['ACT-021 conflicting scope', () => getRunningTestRunsCountAction(a.id)],
      ['ACT-112 conflicting scope', () => getAllTestRunsAction(undefined, undefined, a.id)],
      ['ACT-113 conflicting scope', () => getTestRunByIdAction(runA.id, a.id)],
      ['ACT-115 conflicting scope', () => getAllTestSuiteTestCasesAction(a.id)],
      ['ACT-122 conflicting scope', () => getTestRunStatusAction(runA.id, a.id)],
      ['ACT-123 conflicting scope', () => getTestRunStatusesAction([runA.id], a.id)],
    ] as const) {
      const response = await record(name, fn)
      expect.soft(response).toMatchObject({ success: false, status: 409 })
    }
    fixture.target = ''
    fixture.cookie = ''
    for (const [name, fn] of [
      ['ACT-021 missing scope', () => getRunningTestRunsCountAction()],
      ['ACT-112 missing scope', () => getAllTestRunsAction()],
      ['ACT-113 missing scope', () => getTestRunByIdAction(runA.id)],
      ['ACT-115 missing scope', () => getAllTestSuiteTestCasesAction()],
      ['ACT-116 missing scope', () => getTestRunLogsAction(runA.id)],
      ['ACT-118 missing scope', () => checkTraceViewerStatusAction(runA.runId, randomUUID())],
      ['ACT-121 missing scope', () => checkTestRunNameUniqueAction('Run A')],
    ] as const) {
      const response = await record(name, fn)
      expect.soft(response).toMatchObject({ success: false, status: 400 })
    }
    expect(await getTestRunStatusesAction([runA.id], '')).toMatchObject({ status: 400, success: false })
    const before = await db.testRun.count()
    expect(before).toBe(2)
    expect(await db.testRun.count()).toBe(before)
    fixture.cookie = a.id
    fixture.db = null
    for (const action of [
      () => getRunningTestRunsCountAction(a.id),
      () => getAllTestRunsAction(undefined, undefined, a.id),
      () => getTestRunStatusAction(runA.id, a.id),
    ]) {
      expect(await action()).toMatchObject({ status: 500, success: false })
    }
    fixture.db = db
    await verifyLiteralPages(db, a.id, envA.id)
  } finally {
    fixture.db = null
    await db.$disconnect()
    rmSync(directory, { recursive: true, force: true })
  }
})

async function verifyLiteralPages(db: PrismaClient, targetProjectId: string, environmentId: string) {
  const shared = { targetProjectId, environmentId, startedAt: new Date(1000) }
  await db.testRun.createMany({
    data: [
      ...Array.from({ length: 260 }, (_, i) => ({ ...shared, id: 'z' + i, name: 'QA 5000done #_ ' + i })),
      { ...shared, id: 'b', name: 'QA 50%_done Ω' },
      { ...shared, id: 'a', name: 'QA 50%_done [A]' },
      { ...shared, id: 'c', name: 'QA 50%xdone' },
    ],
  })
  expect((await listTestRuns(targetProjectId, undefined, { q: 'ω' })).items.map(row => row.id)).toEqual(['b'])
  expect((await listTestRuns(targetProjectId, undefined, { q: '%_done ω' })).items.map(row => row.id)).toEqual(['b'])
  const common = await listTestRuns(targetProjectId, undefined, { q: '_', limit: 100 })
  expect(common.items).toHaveLength(100)
  expect(common.nextCursor).toBeTruthy()
  const page = { q: '50%_DONE', limit: 1 }
  const first = await listTestRuns(targetProjectId, undefined, page)
  expect(first.items.map(row => row.id)).toEqual(['b'])
  expect(first.nextCursor).toBeTruthy()
  const second = await listTestRuns(targetProjectId, undefined, { ...page, cursor: first.nextCursor! })
  expect(second.items.map(row => row.id)).toEqual(['a'])
  expect(second.nextCursor).toBeNull()
  expect((await listTestRuns(targetProjectId, undefined, { q: '50%' })).items).toHaveLength(3)
  expect((await listTestRuns(targetProjectId, undefined, { q: '_done' })).items).toHaveLength(2)
}
