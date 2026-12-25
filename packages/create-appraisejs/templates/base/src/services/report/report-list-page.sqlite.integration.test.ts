import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

const holder = vi.hoisted(() => ({ client: undefined as unknown as PrismaClient }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy({}, { get: (_target, key) => Reflect.get(holder.client, key) }),
}))

import { listReportComparisonOptions, listReports } from './report-service'

let directory: string
const project = 'report-page-project'

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-report-page-'))
  const database = join(directory, 'reports.db')
  await copyMigratedTestDatabase(database)
  holder.client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } })
  const client = holder.client
  await createTargetProjectFixture(client, {
    id: project,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'reports:' + project,
    fingerprint: project,
    displayName: project,
  })
  await client.environment.create({
    data: { id: 'env', targetProjectId: project, name: 'Local', baseUrl: 'http://127.0.0.1' },
  })
  await client.testCase.create({ data: { id: 'case', title: 'Case', description: '', targetProjectId: project } })
  const base = Date.UTC(2026, 11, 1)
  for (let index = 0; index < 120; index += 1) {
    const id = `run-${String(index).padStart(3, '0')}`
    await client.testRun.create({
      data: {
        id,
        name: index === 7 ? 'Nightly checkout' : `Run ${index}`,
        targetProjectId: project,
        environmentId: 'env',
        status: 'COMPLETED',
        result: 'PASSED',
        testCases: { create: [{ id: `${id}-case`, testCaseId: 'case' }] },
      },
    })
    await client.report.create({
      data: {
        id: `report-${String(index).padStart(3, '0')}`,
        name: `Report ${index}`,
        testRunId: id,
        targetProjectId: project,
        // Ten reports share each timestamp, so paging must break ties by id.
        createdAt: new Date(base + Math.floor(index / 10) * 60_000),
        testCases: { create: [{ testRunTestCaseId: `${id}-case`, testCaseId: 'case', duration: '1s' }] },
      },
    })
  }
})

afterAll(async () => {
  await holder.client?.$disconnect()
  await rm(directory, { recursive: true, force: true })
})

it('pages every report exactly once, newest first, with only the list fields', async () => {
  const seen: string[] = []
  let cursor: string | undefined
  let pages = 0
  do {
    const page = await listReports(project, { cursor })
    pages += 1
    expect(page.items.length).toBeLessThanOrEqual(50)
    for (const report of page.items) {
      expect(report._count.testCases).toBe(1)
      expect(report.testRun.environment.name).toBe('Local')
      expect('testCases' in report).toBe(false)
    }
    seen.push(...page.items.map(report => report.id))
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  expect(pages).toBe(3)
  expect(new Set(seen).size).toBe(120)
  expect(seen[0]).toBe('report-119')
  expect(seen.at(-1)).toBe('report-000')
})

it('searches report and run names across all reports, not just the first page', async () => {
  const page = await listReports(project, { q: 'nightly' })
  expect(page.items.map(report => report.id)).toEqual(['report-007'])
  await expect(
    listReports(project, { q: 'nightly', cursor: (await listReports(project)).nextCursor! }),
  ).rejects.toThrow('Pagination cursor is invalid')
})

it('keeps an already-chosen comparison report that is not on the current page', async () => {
  const page = await listReports(project)
  const options = await listReportComparisonOptions(project, {
    pageReports: page.items,
    selectedIds: ['report-000', 'not-a-report'],
  })
  expect(options).toHaveLength(51)
  expect(options.at(-1)).toEqual({ id: 'report-000', name: 'Run 0' })
})
