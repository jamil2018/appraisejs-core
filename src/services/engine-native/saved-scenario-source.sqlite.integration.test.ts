import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'

it('prepares native source from actual saved, versioned Actions for the project engine and exports retained source only', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-saved-case-'))
  const db = path.join(root, 'fixture.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    await ensureBuiltInStepDefinitionReadiness(client)
    function invocation(id: string, inputs: Record<string, string>) {
      const definition = builtInStepDefinitions.find(d => d.identity.id === id)!
      return {
        step: { id, version: definition.identity.version, definitionHash: computeStepReferenceHash(definition) },
        inputs,
      }
    }
    for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
      const target = await client.targetProject.create({
        data: {
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'fixture:engine:' + engine,
          displayName: engine,
          fingerprint: 'sha256:' + engine,
          automationFramework: engine,
        },
      })
      await client.environment.create({
        data: { name: 'Fixture', baseUrl: 'http://127.0.0.1:43127', targetProjectId: target.id },
      })
      const testCase = await client.testCase.create({
        data: {
          title: 'Checkout title',
          description: 'owned fixture',
          targetProjectId: target.id,
          steps: {
            create: [
              {
                order: 1,
                gherkinStep: 'Given checkout is open',
                label: 'Open checkout',
                icon: 'NAVIGATION',
                invocationJson: JSON.stringify(invocation('browser.navigation.goto', { url: '/checkout' })),
              },
              {
                order: 2,
                gherkinStep: 'Then the title is Checkout',
                label: 'Check title',
                icon: 'VALIDATION',
                invocationJson: JSON.stringify(
                  invocation('browser.browser.assertion.assert.page.title', { expected: 'Checkout' }),
                ),
              },
            ],
          },
        },
        include: { steps: { orderBy: { order: 'asc' } } },
      })
      const selection = { projectId: target.id, caseId: testCase.id, expectedUpdatedAt: testCase.updatedAt }
      const prepared = await client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, selection))
      expect(prepared.artifact.engine).toBe(engine.toLowerCase())
      expect(prepared.artifact.stepMappings.map(s => s.stepId)).toEqual(testCase.steps.map(s => s.id))
      const repository = new EngineNativeArtifactRepository(client)
      const source = {
        repository,
        projectId: target.id,
        engine: prepared.artifact.engine,
        artifactHash: prepared.artifactHash,
      }
      const first = await exportRetainedNativeArtifact(source)
      const managed = await materializeRetainedNativeArtifact({ ...source, managedRoot: path.join(root, 'runs') })
      expect(managed.executableHash).toBe(prepared.artifact.executableHash)
      for (const file of await repository.files(source))
        expect(await readFile(path.join(managed.root, file.path))).toEqual(file.bytes)
      // Later case edits cannot recompile the retained source.
      await client.testCase.update({
        where: { id: testCase.id },
        data: { title: 'Changed title', updatedAt: new Date(testCase.updatedAt.getTime() + 1) },
      })
      const second = await exportRetainedNativeArtifact(source)
      expect(first.equals(second)).toBe(true)
      await expect(client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, selection))).rejects.toThrow(
        /changed/,
      )
      const files = await repository.files(source)
      for (const f of files) expect(f.bytes.toString('utf8')).not.toContain('http://127.0.0.1:43127')
    }
    expect(await client.engineNativeArtifact.count()).toBe(2)
  } finally {
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
}, 120000)
