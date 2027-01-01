import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { exampleSessionConfiguration } from '@/lib/engine-native/native-session-authoring'
import { saveNativeSessionConfiguration } from './native-session-authoring-service'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'
import { readSessionManifest } from '@/lib/engine-native/native-session-artifact-support'

it('authors exact native session resources and refuses stale/cross-project/secret or unknown Action references', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'native-session-authoring-'))
  const db = path.join(root, 'fixture.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    await ensureBuiltInStepDefinitionReadiness(client)
    for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'native-session-authored:' + engine,
        fingerprint: 'native-session-authored:' + engine,
        displayName: 'Reviewed session ' + engine,
        automationFramework: engine,
      })
      await client.environment.create({
        data: { targetProjectId: project.id, name: 'Owned', baseUrl: 'http://127.0.0.1:43127/' },
      })
      const locator = await client.locator.create({
        data: { targetProjectId: project.id, name: 'Role status', value: '#role' },
      })
      const def = builtInStepDefinitions.find(d => d.identity.id === 'browser.assertions.text')!
      const authored = await client.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Reviewed role',
            description: 'synthetic account',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                label: 'Role text',
                gherkinStep: 'Then role text',
                icon: 'VALIDATION',
                parameters: [],
                invocation: {
                  step: {
                    id: def.identity.id,
                    version: def.identity.version,
                    definitionHash: computeStepReferenceHash(def),
                  },
                  inputs: { target: locator.id, text: 'Role A' },
                },
              },
            ],
          },
          project.id,
          'person',
        ),
      )
      const original = await client.testCase.findUniqueOrThrow({
        where: { id: authored.id },
        include: { steps: { orderBy: { order: 'asc' } } },
      })
      const selection = { projectId: project.id, caseId: original.id, expectedUpdatedAt: original.updatedAt }
      const config = exampleSessionConfiguration(original.steps[0].id)
      const save = (configuration: unknown, selected = selection) =>
        client.$transaction(tx =>
          saveNativeSessionConfiguration(tx, {
            ...selected,
            configuration: configuration === null ? null : JSON.stringify(configuration),
          }),
        )
      await expect(
        save({ ...config, resources: [{ ...config.resources[0], password: 'test-secret-value' }] }),
      ).rejects.toThrow(/Invalid/)
      await expect(
        save({ ...config, events: config.events.map(e => ({ ...e, beforeStepId: 'unknown' })) }),
      ).rejects.toThrow(/missing saved Action/)
      await expect(save(config, { ...selection, projectId: randomUUID() })).rejects.toThrow()
      await save(config)
      const changed = await client.testCase.findUniqueOrThrow({ where: { id: original.id } })
      expect(changed.nativeSessionResourceJson).not.toContain('test-secret-value')
      await expect(save(config)).rejects.toThrow(/changed/)
      const prepared = await client.$transaction(tx =>
        prepareSavedNativeScenarioInTransaction(tx, { ...selection, expectedUpdatedAt: changed.updatedAt }),
      )
      expect(prepared.artifact.engine).toBe(engine.toLowerCase())
      expect(prepared.artifact.stepMappings.map(s => s.stepId)).toEqual([
        'session:open-reviewer',
        'session:authenticate-reviewer',
        original.steps[0].id,
        'session:close-reviewer',
      ])
      expect(readSessionManifest(prepared.artifact.files)?.identityRefs).toEqual(['REVIEWER'])
      expect(prepared.artifact.files.every(f => !f.source.includes('test-secret-value'))).toBe(true)
      await save(null, { ...selection, expectedUpdatedAt: changed.updatedAt })
      expect(
        (await client.testCase.findUniqueOrThrow({ where: { id: original.id } })).nativeSessionResourceJson,
      ).toBeNull()
    }
  } finally {
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
}, 120000)
