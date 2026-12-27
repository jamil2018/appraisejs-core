import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

const state = vi.hoisted(() => ({
  client: null as PrismaClient | null,
  blocked: null as Promise<void> | null,
  entered: null as (() => void) | null,
}))
vi.mock('@/config/db-config', () => ({
  default: new Proxy({}, { get: (_target, key) => Reflect.get(state.client!, key, state.client) }),
}))
vi.mock('./scenario-helper-review', () => ({
  readHelperScenarioReview: async () => {
    if (state.blocked) {
      state.entered?.()
      await state.blocked
    }
    return { helper }
  },
}))

import { handleHelperProposalJob, helperProposalRequest } from './scenario-helper-proposal-jobs'

const revision = 'a'.repeat(64)
const previewHash = 'b'.repeat(64)
const helper = {
  revision,
  previewHash,
  status: 'unresolved',
  consumers: ['Receipt', 'Guest receipt'].map((title, index) => ({
    id: 'scenario-' + index,
    path: `appraise-playwright/scenarios/00${index + 1}.cjs`,
    title,
    input: { route: '/receipt', title },
    diff: {
      edits: [
        { line: 2, text: 'start' },
        { line: 5, text: 'end' },
      ],
      context: ['approved route', 'approved title'],
    },
  })),
}
const project = { id: 'helper-job-project' } as ActiveProjectContext
const base = { view: 'staged' as const, revision, previewHash }
let directory: string
let databasePath: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-helper-job-'))
  databasePath = join(directory, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  state.client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  await state.client.targetProject.create({
    data: {
      id: project.id,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'path:' + directory,
      canonicalPath: directory,
      displayName: 'Helper job fixture',
      fingerprint: 'sha256:' + 'c'.repeat(64),
    },
  })
})
afterEach(async () => {
  state.blocked = null
  state.entered = null
  await state.client?.$disconnect()
  state.client = null
  await rm(directory, { recursive: true, force: true })
})

async function start(previous: string | null, name: 'verifyRouteAndTitle' | 'confirmRouteAndPageTitle') {
  return handleHelperProposalJob(project, { action: 'start', ...base, previous, name })
}
async function load() {
  return handleHelperProposalJob(project, { action: 'load', ...base })
}

it('retains both meaningful revisions through reload and refuses a stale predecessor', async () => {
  expect(
    helperProposalRequest.safeParse({ action: 'start', ...base, previous: null, name: 'executeCode' }).success,
  ).toBe(false)
  const first = await start(null, 'verifyRouteAndTitle')
  expect(first.status).toBe('queued')
  if (first.status !== 'queued') throw new Error('First job did not queue')
  expect(await start(null, 'confirmRouteAndPageTitle')).toMatchObject({ status: 'stale' })
  expect(await load()).toMatchObject({ active: { attempt: first.attempt, state: 'queued' }, history: [] })
  expect(await handleHelperProposalJob(project, { action: 'advance', ...base, attempt: first.attempt })).toMatchObject({
    status: 'ready',
  })
  const one = await load()
  if (one.status !== 'ok') throw new Error('First proposal was not readable')
  expect(one.history).toHaveLength(1)
  expect(one.history[0].proposal.affected.map(caller => caller.title)).toEqual(['Receipt', 'Guest receipt'])
  expect(one.history[0].proposal.affected[1].call).toContain('Guest receipt')
  const previous = one.history[0].proposal.revision
  expect(await start(previous, 'verifyRouteAndTitle')).toMatchObject({ status: 'stale' })
  expect(await start(null, 'confirmRouteAndPageTitle')).toMatchObject({ status: 'stale' })
  const second = await start(previous, 'confirmRouteAndPageTitle')
  if (second.status !== 'queued') throw new Error('Revision job did not queue')
  await handleHelperProposalJob(project, { action: 'advance', ...base, attempt: second.attempt })
  const two = await load()
  if (two.status !== 'ok') throw new Error('Revision history was not readable')
  expect(two.history).toHaveLength(2)
  expect(two.history[0]).toEqual(one.history[0])
  expect(two.history[1].proposal).toMatchObject({ previous, signature: 'confirmRouteAndPageTitle({ route, title })' })
  expect(two.history[1].proposal.affected[0].call).toBe(
    'confirmRouteAndPageTitle({"route":"/receipt","title":"Receipt"})',
  )
  expect(two.history[1].proposal.revision).not.toBe(previous)
  const reopened = new PrismaClient({
    datasources: { db: { url: `file:${databasePath}?connection_limit=1` } },
  })
  await state.client!.$disconnect()
  state.client = reopened
  const persisted = await load()
  if (persisted.status !== 'ok') throw new Error('Saved history unavailable')
  expect(persisted.history).toHaveLength(2)
})

it('canceling a claimed job fences its late result and leaves previous revision intact', async () => {
  const first = await start(null, 'verifyRouteAndTitle')
  if (first.status !== 'queued') throw new Error('First job did not queue')
  await handleHelperProposalJob(project, { action: 'advance', ...base, attempt: first.attempt })
  const one = await load()
  if (one.status !== 'ok') throw new Error('First proposal was not readable')
  const second = await start(one.history[0].proposal.revision, 'confirmRouteAndPageTitle')
  if (second.status !== 'queued') throw new Error('Second job did not queue')
  let resume!: () => void
  let entered!: () => void
  const reached = new Promise<void>(resolve => (entered = resolve))
  state.blocked = new Promise<void>(resolve => (resume = resolve))
  state.entered = entered
  const finishing = handleHelperProposalJob(project, { action: 'advance', ...base, attempt: second.attempt })
  await reached
  expect(await handleHelperProposalJob(project, { action: 'cancel', ...base, attempt: second.attempt })).toMatchObject({
    status: 'cancelled',
  })
  state.blocked = null
  resume()
  expect(await finishing).toMatchObject({ status: 'cancelled' })
  const after = await load()
  expect(after.status).toBe('ok')
  if (after.status === 'ok') expect(after.history).toEqual(one.history)
  expect(await state.client!.scenarioHelperProposalJob.count({ where: { status: 'ready' } })).toBe(1)
  const replacement = await start(one.history[0].proposal.revision, 'confirmRouteAndPageTitle')
  if (replacement.status !== 'queued') throw new Error('Replacement did not queue')
  expect(replacement.attempt).not.toBe(second.attempt)
  expect(
    await handleHelperProposalJob(project, { action: 'advance', ...base, attempt: replacement.attempt }),
  ).toMatchObject({ status: 'ready' })
  const persisted = await load()
  if (persisted.status !== 'ok') throw new Error('Saved history unavailable')
  expect(persisted.history).toHaveLength(2)
})
