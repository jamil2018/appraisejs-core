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
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'
import { registerNativeFixture } from './native-fixture-service'
import { nativeCiPackageFiles } from '@/lib/engine-native/ci-package'

it('authoring resolves exact project fixture and full URL/log contracts for both selected native engines; run and CI receive identical retained files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'native-bound-source-'))
  const db = path.join(root, 'test.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    await ensureBuiltInStepDefinitionReadiness(client)
    const invocation = (id: string, inputs: Record<string, string>) => {
      const def = builtInStepDefinitions.find(d => d.identity.id === id)!
      return { step: { id, version: def.identity.version, definitionHash: computeStepReferenceHash(def) }, inputs }
    }
    for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
      const project = await client.targetProject.create({
        data: {
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'fixture:' + engine,
          fingerprint: 'fixture:' + engine,
          displayName: engine,
          automationFramework: engine,
        },
      })
      await client.environment.create({
        data: { targetProjectId: project.id, name: 'Owned', baseUrl: 'http://127.0.0.1:54320/' },
      })
      const locator = await client.locator.create({
        data: { targetProjectId: project.id, name: 'Upload', value: '#file' },
      })
      const fixture = await registerNativeFixture(client, {
        projectId: project.id,
        name: 'owned.txt',
        bytes: Buffer.from('exact reviewed file'),
      })
      const invocations = [
        invocation('browser.navigation.goto', { url: '/' }),
        invocation('browser.forms.upload.file', { elementName: locator.id, filePath: fixture.reference }),
        invocation('browser.browser.assertion.assert.full.url', { expected: 'http://127.0.0.1:54320/' }),
        invocation('browser.random.data.generate.random.first.name.and.save.in.variable', {
          variableName: 'sampleName',
        }),
        invocation('browser.data.diagnostics.log.stored.variable', { variableName: 'sampleName' }),
      ]
      const saved = await client.testCase.create({
        data: {
          targetProjectId: project.id,
          title: 'Reviewed fixtures',
          description: 'synthetic test',
          steps: {
            create: invocations.map((inv, i) => ({
              order: i + 1,
              label: inv.step.id,
              gherkinStep: 'When ' + inv.step.id,
              icon: 'DEBUG',
              invocationJson: JSON.stringify(inv),
            })),
          },
        },
      })
      const prepared = await client.$transaction(tx =>
        prepareSavedNativeScenarioInTransaction(tx, {
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: saved.updatedAt,
        }),
      )
      const manifest = prepared.artifact.files.find(f => f.path === 'native-fixtures.json')!
      expect(JSON.parse(manifest.source)).toEqual([
        { name: fixture.name, sha256: fixture.sha256, base64: Buffer.from('exact reviewed file').toString('base64') },
      ])
      expect(prepared.artifact.stepMappings).toHaveLength(5)
      const repository = new EngineNativeArtifactRepository(client)
      const selection = { projectId: project.id, engine: prepared.artifact.engine, artifactHash: prepared.artifactHash }
      const managed = await materializeRetainedNativeArtifact({
        repository,
        ...selection,
        managedRoot: path.join(root, 'managed'),
      })
      const ci = nativeCiPackageFiles(prepared, { allowDataChanges: true })
      for (const f of await repository.files(selection)) {
        expect(await readFile(path.join(managed.root, f.path))).toEqual(f.bytes)
        expect(ci.find(x => x.name.endsWith('/' + f.path))?.bytes).toEqual(f.bytes)
      }
    }
  } finally {
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
}, 120000)
