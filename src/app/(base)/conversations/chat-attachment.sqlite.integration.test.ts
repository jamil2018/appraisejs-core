import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { loadChatAttachment } from './chat-attachment'

let client: PrismaClient
vi.mock('@/config/db-config', () => ({
  get default() {
    return client
  },
}))

it('resolves only the selected failed step in the requested report and project', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-chat-step-'))
  const database = path.join(directory, 'step.db')
  await copyMigratedTestDatabase(database)
  client = new PrismaClient({ datasources: { db: { url: `file:${database}` } } })
  try {
    for (const project of ['checkout', 'other']) {
      await createTargetProjectFixture(client, {
        id: project,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `path:${directory}/${project}`,
        canonicalPath: `${directory}/${project}`,
        displayName: project,
        fingerprint: project,
      })
    }
    const targetProjectId = 'checkout'
    const env = await client.environment.create({
      data: { targetProjectId, name: 'Local', baseUrl: 'http://127.0.0.1' },
    })
    const run = await client.testRun.create({ data: { targetProjectId, name: 'Fixture', environmentId: env.id } })
    for (const id of ['report-1', 'report-2']) {
      const report = await client.report.create({ data: { id, testRunId: run.id, targetProjectId, name: id } })
      const feature = await client.reportFeature.create({
        data: { reportId: report.id, name: 'Checkout', uri: 'checkout.feature', line: 1, keyword: 'Feature' },
      })
      const scenario = await client.reportScenario.create({
        data: {
          reportFeatureId: feature.id,
          name: 'Guest checkout',
          line: 2,
          keyword: 'Scenario',
          type: 'scenario',
          cucumberId: 'guest-checkout',
        },
      })
      for (const [order, status] of (['FAILED', 'PASSED'] as const).entries()) {
        await client.reportStep.create({
          data: {
            id: `${report.id}-${status}`,
            reportScenarioId: scenario.id,
            keyword: 'THEN',
            name: 'Confirm order number',
            status,
            duration: '2',
            order,
          },
        })
      }
    }
    const selected = { kind: 'report', record: 'report-1', step: 'report-1-FAILED' }
    expect(await loadChatAttachment(targetProjectId, selected)).toEqual({
      kind: 'REPORT',
      id: 'report-1',
      reportStepId: selected.step,
      title: 'Failed step · Confirm order number',
    })
    expect(await loadChatAttachment(targetProjectId, { kind: 'report', record: 'report-1' })).toEqual({
      kind: 'REPORT',
      id: 'report-1',
      title: 'report-1',
    })
    expect(await loadChatAttachment(targetProjectId, {})).toBeUndefined()
    const unavailable = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' }
    for (const query of [
      { ...selected, record: 'report-2' },
      { ...selected, kind: 'test-run' },
      { ...selected, step: 'report-1-PASSED' },
      { ...selected, step: 'missing' },
      { ...selected, step: '' },
      { step: selected.step },
    ]) {
      await expect(loadChatAttachment(targetProjectId, query)).rejects.toMatchObject(unavailable)
    }
    await expect(loadChatAttachment('other', selected)).rejects.toMatchObject(unavailable)
    await client.reportStep.update({ where: { id: selected.step }, data: { hidden: true } })
    await expect(loadChatAttachment(targetProjectId, selected)).rejects.toMatchObject(unavailable)
    await client.reportStep.update({ where: { id: selected.step }, data: { hidden: false } })
    await client.report.update({ where: { id: 'report-1' }, data: { targetProjectId: 'other' } })
    await expect(loadChatAttachment('other', selected)).rejects.toMatchObject(unavailable)
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
