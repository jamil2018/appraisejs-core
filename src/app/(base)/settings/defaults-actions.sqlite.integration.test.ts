import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { hashQualityJourneyRequirement } from '@/lib/quality-journey/requirement-contracts'
import { readJourneyTargets } from '@/services/workspace-defaults/journey-targets'
import { ACTIVE_PROJECT_COOKIE, APPRAISE_REQUEST_TARGET_HEADER } from '@/lib/project-scope'
import { environmentFields, preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import { registerTargetProject } from '@/services/target-project/target-project-service'
import {
  readEffectiveDefaults,
  readPersonalDefaults,
  readProjectDefaults,
  saveProjectDefaults,
} from '@/services/workspace-defaults/workspace-defaults-service'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { updatePersonalDefaults, updateProjectDefaults } from './defaults-actions'

const fixture = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined, cookie: '', target: '' }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.db
  },
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({
  cookies: async () => new Map([[ACTIVE_PROJECT_COOKIE, { value: fixture.cookie }]]),
  headers: async () => new Headers({ [APPRAISE_REQUEST_TARGET_HEADER]: fixture.target }),
}))

let directory: string
let db: PrismaClient
function openDatabase() {
  db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'settings.db')}?connection_limit=1` } } })
  fixture.db = db
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-defaults-'))
  await copyMigratedTestDatabase(join(directory, 'settings.db'))
  openDatabase()
  fixture.cookie = 'alpha'
  fixture.target = '/settings/project'
  for (const id of ['alpha', 'beta']) {
    await createTargetProjectFixture(db, {
      id,
      displayName: id,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: id,
      fingerprint: id,
    })
  }
}, 30_000)

afterEach(async () => {
  await db?.$disconnect()
  if (directory) await rm(directory, { recursive: true, force: true })
})

async function environment(targetProjectId: string, name: string) {
  return db.environment.create({
    data: {
      targetProjectId,
      name,
      baseUrl: 'https://example.test',
      credentialState: 'REFERENCE_CONFIGURED',
      passwordEnvironmentVariable: 'FIXTURE_SECRET_REF',
    },
  })
}

it('persists overrides through a reopen and restores inheritance when cleared or the project is removed', async () => {
  expect(await readEffectiveDefaults('alpha')).toEqual({})
  const personal = { browser: 'CHROMIUM', workers: 3, selection: 'tags', reportView: 'detail' }
  const project = { browser: 'WEBKIT', autonomy: 'BALANCED' }
  expect(await updatePersonalDefaults(personal)).toMatchObject({ success: true })
  expect(await updateProjectDefaults('alpha', project)).toMatchObject({ success: true })
  expect(revalidatePath).toHaveBeenCalledTimes(2)
  expect(revalidatePath).toHaveBeenCalledWith('/', 'layout')
  await db.$disconnect()
  openDatabase()
  const started = await readEffectiveDefaults('alpha')
  expect(started).toEqual({ ...personal, ...project })
  expect(await readEffectiveDefaults('beta')).toEqual(personal)
  expect(await updateProjectDefaults('alpha', {})).toMatchObject({ success: true })
  expect(await readEffectiveDefaults('alpha')).toEqual(personal)
  expect(started.browser).toBe('WEBKIT')
  await db.targetProject.delete({ where: { id: 'alpha' } })
  expect(await db.projectDefaults.count()).toBe(0)
  expect(await readPersonalDefaults()).toEqual(personal)
})

it('uses the Settings URL over a switched cookie and never trusts a caller ID alone', async () => {
  const change = { workers: 2 }
  await expect(updateProjectDefaults('beta', change)).resolves.toMatchObject({ success: false })
  fixture.cookie = ''
  await expect(updateProjectDefaults('alpha', change)).resolves.toMatchObject({ success: false })
  fixture.cookie = 'beta'
  fixture.target = '/settings/project?project=unknown'
  await expect(updateProjectDefaults('beta', change)).resolves.toMatchObject({ success: false })
  fixture.target = '/settings/project?project=alpha'
  await expect(updateProjectDefaults('beta', change)).resolves.toMatchObject({ success: false })
  expect(revalidatePath).not.toHaveBeenCalled()
  expect(await updateProjectDefaults('alpha', change)).toMatchObject({ success: true })
  expect(await readProjectDefaults('beta')).toEqual({})
  expect(await readProjectDefaults('alpha')).toEqual(change)
})

it('rejects invalid input without invalidating cached pages or silently modifying preferences', async () => {
  expect(await updatePersonalDefaults({ autonomy: 'FULL' })).toMatchObject({ success: false })
  expect(await updateProjectDefaults('alpha', { workers: 42 })).toMatchObject({ success: false })
  await expect(saveProjectDefaults('absent', {})).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(revalidatePath).not.toHaveBeenCalled()
  expect(await db.projectDefaults.count()).toBe(0)
  expect(await db.workspaceDefaults.count()).toBe(0)
  await db.workspaceDefaults.create({ data: { id: 'personal', payload: '{invalid' } })
  await db.projectDefaults.create({ data: { targetProjectId: 'alpha', payload: '{"autonomy":"FULL"}' } })
  expect(await readEffectiveDefaults('alpha')).toEqual({})
})

it('refuses archived, deleted and foreign environments on every field and clears stale choices on reads', async () => {
  const valid = await environment('alpha', 'valid')
  const archived = await environment('alpha', 'archived')
  const removed = await environment('alpha', 'removed')
  const moved = await environment('alpha', 'moved')
  const changed = await environment('alpha', 'changed')
  const preferences = {
    workers: 4,
    environmentId: valid.id,
    actionTrialEnvironmentId: archived.id,
    journeyExecutionEnvironmentId: removed.id,
    locatorPickerEnvironmentId: moved.id,
    journeyExplorationEnvironmentId: changed.id,
  }
  expect(await updateProjectDefaults('alpha', preferences)).toMatchObject({ success: true })
  expect(await readProjectDefaults('alpha')).toEqual(preferences)
  const saved = await db.projectDefaults.findUniqueOrThrow({ where: { targetProjectId: 'alpha' } })
  expect(saved.payload).not.toContain('FIXTURE_SECRET_REF')
  await db.environment.update({ where: { id: archived.id }, data: { archivedAt: new Date() } })
  await db.environment.delete({ where: { id: removed.id } })
  await db.environment.update({ where: { id: moved.id }, data: { targetProjectId: 'beta' } })
  await db.environment.update({ where: { id: changed.id }, data: { baseUrl: 'https://example.test/?query=invalid' } })
  const actual = await readEffectiveDefaults('alpha')
  expect(actual).toEqual({ workers: 4, environmentId: valid.id })
  for (const field of environmentFields) {
    if (field !== 'environmentId') expect(preferredEnvironment([valid], actual, field)).toBeUndefined()
    for (const stale of [archived, removed, moved]) {
      await expect(saveProjectDefaults('alpha', { workers: 6, [field]: stale.id })).rejects.toMatchObject({
        code: 'VALIDATION',
      })
    }
  }
  expect(await updateProjectDefaults('alpha', { journeyExplorationEnvironmentId: changed.id })).toMatchObject({
    success: false,
  })
  expect(await db.projectDefaults.findUniqueOrThrow({ where: { targetProjectId: 'alpha' } })).toEqual(saved)
  expect(revalidatePath).toHaveBeenCalledTimes(1)
})

it('seeds the engine only for new registrations and preserves exact previous Chat, Journey and run records', async () => {
  const targetProjectId = 'alpha'
  const env = await environment(targetProjectId, 'run')
  const old = await registerTargetProject({ path: directory })
  expect(old.automationFramework).toBeNull()
  const chat = await db.projectConversation.create({
    data: {
      targetProjectId,
      title: 'Previous chat',
      replySelectionJson: '{"provider":"CLAUDE_CODE","model":"sonnet"}',
    },
  })
  const journey = await db.qualityJourney.create({
    data: {
      id: 'journey',
      targetProjectId,
      rootIdempotencyKey: 'previous',
      rootRequestHash: 'previous',
      activeCycleId: 'cycle',
      stateHash: 'state',
      analysisReviewHash: 'review',
    },
  })
  const run = await db.testRun.create({
    data: {
      targetProjectId,
      environmentId: env.id,
      name: 'Previous run',
      status: 'COMPLETED',
      result: 'PASSED',
      environmentSnapshotJson: '{"name":"run"}',
      environmentSnapshotHash: 'recorded',
    },
  })
  expect(
    await updatePersonalDefaults({
      newProjectEngine: 'PLAYWRIGHT',
      chat: { provider: 'CHATGPT', model: 'gpt-6.1-sol' },
    }),
  ).toMatchObject({ success: true })
  expect(
    await updateProjectDefaults(targetProjectId, {
      autonomy: 'BALANCED',
      browser: 'WEBKIT',
      workers: 4,
      environmentId: env.id,
    }),
  ).toMatchObject({ success: true })
  expect((await registerTargetProject({ path: directory })).automationFramework).toBeNull()
  const newProject = await registerTargetProject({ path: await mkdtemp(join(directory, 'another-')) })
  expect(newProject.automationFramework).toBe('PLAYWRIGHT')
  expect(await db.projectConversation.findMany()).toEqual([chat])
  expect(await db.qualityJourney.findMany()).toEqual([journey])
  expect(await db.testRun.findMany()).toEqual([run])
  expect(await db.environment.findMany()).toEqual([env])
  expect(await db.qualityJourneyExecutionConsent.count()).toBe(0)
  expect(await db.qualityJourneyProviderRun.count()).toBe(0)
})

it('uses only the active requirement, then respects the verified design without recording permission', async () => {
  const targetProjectId = 'alpha'
  const outside = await environment(targetProjectId, 'A outside')
  const explore = await environment(targetProjectId, 'B explore')
  const execute = await environment(targetProjectId, 'C execute')
  const journeyId = 'journey'
  await db.qualityJourney.create({
    data: {
      id: journeyId,
      targetProjectId,
      rootIdempotencyKey: 'target',
      rootRequestHash: 'request',
      activeCycleId: 'cycle',
      stateHash: 'state',
      analysisReviewHash: 'review',
      activeRevisionIdsJson: JSON.stringify({ journey: 'current' }),
    },
  })
  for (const [id, revision, environmentIds] of [
    ['prior', 1, [outside.id]],
    ['current', 2, [explore.id, execute.id]],
  ] as const) {
    const requirement = { objective: 'Check a basket', environmentIds }
    await db.qualityJourneyRevision.create({
      data: {
        id,
        revision,
        journeyId,
        contentJson: JSON.stringify(requirement),
        contentHash: hashQualityJourneyRequirement(requirement),
      },
    })
  }
  const targets = () => readJourneyTargets(targetProjectId, journeyId, 'current')
  await saveProjectDefaults(targetProjectId, { environmentId: outside.id })
  expect((await targets()).execution.map(row => row.id)).toEqual([explore.id, execute.id])
  await saveProjectDefaults(targetProjectId, {
    journeyExplorationEnvironmentId: explore.id,
    journeyExecutionEnvironmentId: execute.id,
  })
  const started = await targets()
  expect(started.execution.map(row => row.id)).toEqual([execute.id, explore.id])
  expect(started.discoveryPreference).toBe(explore.id)
  await db.journeyDesign.create({ data: { journeyId, targetProjectId, environmentId: explore.id } })
  expect((await targets()).execution.map(row => row.id)).toEqual([explore.id])
  expect(started.execution[0].id).toBe(execute.id)
  expect(await db.qualityJourneyExecutionConsent.count()).toBe(0)
})

it('enables Selenium defaults only for native registration, preserving fixed engines and explicit overrides', async () => {
  try {
    const personal = { newProjectEngine: 'SELENIUM', scenarioEditor: 'linear' }
    vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '0')
    expect(await updatePersonalDefaults(personal)).toMatchObject({ success: false })
    vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
    expect(await updatePersonalDefaults({ ...personal, autonomy: 'BALANCED' })).toMatchObject({ success: false })
    expect(await updateProjectDefaults('alpha', { autonomy: 'BALANCED' })).toMatchObject({ success: false })
    expect(await updatePersonalDefaults(personal)).toMatchObject({ success: true })
    expect(await updateProjectDefaults('alpha', { newProjectEngine: 'PLAYWRIGHT' })).toMatchObject({ success: false })
    const path = await mkdtemp(join(directory, 'native-'))
    const project = await registerTargetProject({ path })
    expect(project.automationFramework).toBe('SELENIUM')
    const override = await registerTargetProject({
      path: await mkdtemp(join(directory, 'explicit-')),
      automationFramework: 'PLAYWRIGHT',
    })
    expect(override.automationFramework).toBe('PLAYWRIGHT')
    await expect(registerTargetProject({ path, automationFramework: 'PLAYWRIGHT' })).rejects.toThrow(/already exists/)
    vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '0')
    expect((await readPersonalDefaults()).scenarioEditor).toBe('linear')
    expect(
      (await registerTargetProject({ path: await mkdtemp(join(directory, 'legacy-')) })).automationFramework,
    ).toBeNull()
    expect((await registerTargetProject({ path })).automationFramework).toBe('SELENIUM')
    expect(await db.testRun.count()).toBe(0)
    expect(await db.qualityJourneyExecutionConsent.count()).toBe(0)
  } finally {
    vi.unstubAllEnvs()
  }
})
