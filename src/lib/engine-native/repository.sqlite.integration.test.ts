import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { EngineNativeArtifactRepository } from './repository'
import { prepareReviewedEngineSource } from './prepare'
import { preparePlaywrightArtifact } from './playwright'
import { ENGINE_NATIVE_COMPILER_REVISION, type EngineNativePlan, type NativeEngine } from './artifact'

const exec = promisify(execFile)
const action = { id: 'open', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) }
const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'case-50',
      scenarioRevisionId: 'rev-1',
      title: 'Free shipping',
      steps: [
        { stepId: 'open', operationId: 'browser.navigation.goto', version: '1', inputs: { url: '/checkout' }, action },
        {
          stepId: 'check',
          operationId: 'browser.text.assertion.assert.element.equals.text',
          version: '1',
          inputs: { elementName: '#shipping', elementText: 'Free', shouldEqual: true },
          action: { ...action, id: 'check' },
        },
      ],
    },
  ],
}

it('retains independently prepared engine artifacts in SQLite, serves identical bytes and preserves historical revisions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'appraise-native-artifact-db-'))
  const url = 'file:' + path.join(dir, 'native.db')
  const client = new PrismaClient({ datasources: { db: { url } } })
  try {
    await writeFile(path.join(dir, 'native.db'), '', { flag: 'wx' })
    await exec(
      process.execPath,
      [path.resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate'],
      {
        env: { ...process.env, DATABASE_URL: url },
        timeout: 90000,
      },
    )
    const project = await client.targetProject.create({
      data: {
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'fixture:native-artifact',
        displayName: 'Fixture',
        fingerprint: 'sha256:' + 'c'.repeat(64),
        automationFramework: 'PLAYWRIGHT',
      },
    })
    const other = await client.targetProject.create({
      data: {
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'fixture:other-artifact',
        displayName: 'Other Fixture',
        fingerprint: 'sha256:' + 'd'.repeat(64),
        automationFramework: 'SELENIUM',
      },
    })
    const repository = new EngineNativeArtifactRepository(client)
    for (const engine of ['playwright', 'selenium'] as NativeEngine[]) {
      const ownedProject = engine === 'playwright' ? project.id : other.id
      const foreignProject = engine === 'playwright' ? other.id : project.id
      const prepared = await prepareReviewedEngineSource({ repository, projectId: ownedProject, engine, plan })
      const selection = { projectId: ownedProject, engine, artifactHash: prepared.artifactHash }
      expect(await repository.files(selection)).toEqual(await repository.files(selection))
      expect(await repository.read(selection)).toEqual(prepared)
      expect(await prepareReviewedEngineSource({ repository, projectId: ownedProject, engine, plan })).toEqual(prepared)
      await expect(repository.read({ ...selection, projectId: foreignProject })).rejects.toThrow(/project/)
    }
    expect(await client.engineNativeArtifact.count()).toBe(2)
    await expect(
      prepareReviewedEngineSource({ repository, projectId: project.id, engine: 'selenium', plan }),
    ).rejects.toThrow(/selected project engine/)
    const original = preparePlaywrightArtifact(plan)
    const generated = {
      ...original,
      files: original.files.map((file, index) =>
        index === 0 ? { ...file, source: file.source + '\n// different emitter bytes' } : file,
      ),
    }
    await expect(repository.prepare({ projectId: project.id, engine: 'playwright', plan, generated })).rejects.toThrow(
      /different retained source/,
    )
    const revised = { cases: plan.cases.map(c => ({ ...c, scenarioRevisionId: 'rev-2' })) }
    await prepareReviewedEngineSource({ repository, projectId: project.id, engine: 'playwright', plan: revised })
    expect(await client.engineNativeArtifact.count()).toBe(3)
    const oldSource = await repository.prepare({
      projectId: project.id,
      engine: 'playwright',
      plan: { ...plan, compilerRevision: 'native-v20-advanced-native-actions' },
      generated,
    })
    const successor = await prepareReviewedEngineSource({
      repository,
      projectId: project.id,
      engine: 'playwright',
      plan: { ...plan, compilerRevision: ENGINE_NATIVE_COMPILER_REVISION },
    })
    expect(successor.artifactHash).not.toBe(oldSource.artifactHash)
    expect(await repository.readHistorical({
      projectId: project.id,
      engine: 'playwright',
      artifactHash: oldSource.artifactHash,
    })).toEqual(oldSource)
  } finally {
    await client.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
}, 120000)
