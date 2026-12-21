import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PrismaClient, StepIcon } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'

const owner = vi.hoisted(() => ({ client: null as PrismaClient | null }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return owner.client
  },
}))

import { registerTargetProject } from '@/services/target-project/target-project-service'
import { createModule } from '@/services/module/module-service'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { createTestSuiteFromInput } from '@/services/test-suite/test-suite-service'
import { createTestCaseFromInput } from '@/services/test-case/test-case-service'
import { createTag, deleteTags, updateTag } from './tag-service'

it('name-only manual rename preserves linked case, suite and historical run in UNKNOWN local scope', async () => {
  const dir = mkdtempSync('/private/tmp/qa-tag-rename-')
  const workspace = path.join(dir, 'workspace')
  mkdirSync(workspace)
  writeFileSync(
    path.join(workspace, 'package.json'),
    JSON.stringify({ name: 'qa-tag-rename', version: '1.0.0', scripts: {} }),
  )
  const url = 'file:' + path.join(dir, 'qa.db')
  try {
    for (const args of [
      [path.join(process.cwd(), 'scripts/migrate-compatible.mjs')],
      ['--import', 'tsx', path.join(process.cwd(), 'scripts/sync-step-definitions.ts')],
    ])
      execFileSync(process.execPath, args, {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: url },
        stdio: 'pipe',
        timeout: 60000,
      })
    const db = (owner.client = new PrismaClient({ datasources: { db: { url } } }))
    const project = await registerTargetProject(
      {
        path: workspace,
        displayName: 'Tag rename fixture',
        environment: { name: 'Local', baseUrl: 'http://127.0.0.1:43981' },
      },
      db,
    )
    const environment = await db.environment.findFirstOrThrow({ where: { targetProjectId: project.id } })
    const pagesModule = await createModule({ name: 'Pages', parentId: ROOT_MODULE_UUID }, project.id)
    const tag = await createTag({ name: 'Historical', tagExpression: '@historical' }, project.id)
    const suite = await createTestSuiteFromInput(
      { name: 'Smoke', moduleId: pagesModule.id, tagIds: [tag.id] },
      project.id,
    )
    const definition = builtInStepDefinitions.find(
      row => row.identity.id === 'browser.navigation.navigate.to.environment.base.url',
    )!
    const savedCase = await createTestCaseFromInput(
      {
        title: 'Home',
        description: '',
        testSuiteIds: [suite.id],
        tagIds: [tag.id],
        flowBlocks: [],
        steps: [
          {
            gherkinStep: 'When I navigate',
            label: 'Navigate',
            icon: StepIcon.NAVIGATION,
            parameters: [],
            order: 0,
            invocation: {
              step: {
                id: definition.identity.id,
                version: definition.identity.version,
                definitionHash: computeStepReferenceHash(definition),
              },
              inputs: {},
            },
          },
        ],
      },
      project.id,
    )
    const run = await db.testRun.create({
      data: {
        name: 'Historical run',
        targetProjectId: project.id,
        environmentId: environment.id,
        status: 'COMPLETED',
        result: 'PASSED',
        completedAt: new Date(),
        tags: { connect: [{ id: tag.id }] },
      },
    })
    const links = async () => ({
      cases: (await db.testCase.findMany({ where: { tags: { some: { id: tag.id } } } })).map(row => row.id),
      suites: (await db.testSuite.findMany({ where: { tags: { some: { id: tag.id } } } })).map(row => row.id),
      runs: (await db.testRun.findMany({ where: { tags: { some: { id: tag.id } } } })).map(row => row.id),
    })
    const originalLinks = await links()
    expect(originalLinks).toEqual({ cases: [savedCase.id], suites: [suite.id], runs: [run.id] })
    const before = await db.tag.findUniqueOrThrow({ where: { id: tag.id } })
    await expect(
      updateTag(tag.id, { name: 'No version', tagExpression: '@historical' }, project.id, undefined, true),
    ).rejects.toMatchObject({ statusCode: 409 })
    const coverageBefore = await db.qualityJourneySharedResourceCoverage.findMany({
      where: { targetProjectId: project.id },
      orderBy: { kind: 'asc' },
    })
    await expect(
      updateTag(
        tag.id,
        { name: 'Historical renamed', tagExpression: '@historical' },
        project.id,
        '2000-01-01T00:00:00.000Z',
        true,
      ),
    ).rejects.toMatchObject({ statusCode: 409 })
    await expect(
      updateTag(
        tag.id,
        { name: 'Historical renamed', tagExpression: '@historical_renamed' },
        project.id,
        before.updatedAt.toISOString(),
        true,
      ),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await db.tag.findUniqueOrThrow({ where: { id: tag.id } })).toEqual(before)
    expect(await links()).toEqual(originalLinks)
    await updateTag(
      tag.id,
      { name: 'Historical renamed', tagExpression: '@historical' },
      project.id,
      before.updatedAt.toISOString(),
      true,
    )
    const after = await db.tag.findUniqueOrThrow({ where: { id: tag.id } })
    expect(after).toMatchObject({ id: tag.id, name: 'Historical renamed', tagExpression: '@historical' })
    expect(await links()).toEqual(originalLinks)
    const coverageAfter = await db.qualityJourneySharedResourceCoverage.findMany({
      where: { targetProjectId: project.id },
      orderBy: { kind: 'asc' },
    })
    expect(coverageAfter.map(row => row.state)).toEqual(coverageBefore.map(row => row.state))
    await expect(deleteTags([tag.id], project.id)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'HISTORICAL_RUN_REFERENCE' },
    })
    expect(await links()).toEqual(originalLinks)
    expect(await db.tag.findUniqueOrThrow({ where: { id: tag.id } })).toEqual(after)
    await db.manualAuthoringOrigin.delete({ where: { projectId: project.id } })
    await expect(
      updateTag(
        tag.id,
        { name: 'Cannot bypass origin', tagExpression: '@historical' },
        project.id,
        after.updatedAt.toISOString(),
        true,
      ),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect(await db.tag.findUniqueOrThrow({ where: { id: tag.id } })).toEqual(after)
    expect(await links()).toEqual(originalLinks)
  } finally {
    await owner.client?.$disconnect()
    owner.client = null
    rmSync(dir, { recursive: true, force: true })
  }
}, 90000)
