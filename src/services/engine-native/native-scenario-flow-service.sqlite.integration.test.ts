import { PrismaClient } from '@prisma/client'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { previewPlaywrightProject } from '@/services/coordinator/playwright-project-export'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { saveIndependentNativeFlow } from './native-scenario-flow-service'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'

it('preserves saved visual grouping, exact executable source, versioned flow authoring and historical bytes for both engines', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'native-flow-db-'))
  const db = path.join(dir, 'test.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    await ensureBuiltInStepDefinitionReadiness(client)
    for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
      const projectId = randomUUID()
      await createTargetProjectFixture(client, {
        id: projectId,
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'native-flow:' + projectId,
        fingerprint: 'sha256:' + projectId,
        displayName: engine,
        automationFramework: engine,
      })
      await client.environment.create({
        data: { targetProjectId: projectId, name: 'Synthetic test site', baseUrl: 'http://127.0.0.1:43217/' },
      })
      const invoke = (id: string, inputs: Record<string, string>) => {
        const d = builtInStepDefinitions.find(x => x.identity.id === id)!
        return { step: { id, version: d.identity.version, definitionHash: computeStepReferenceHash(d) }, inputs }
      }
      const ids = [randomUUID(), randomUUID(), randomUUID()]
      const made = await client.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Scenario group native ' + engine,
            description: 'Synthetic test',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                nodeId: ids[0],
                label: 'Open',
                gherkinStep: 'Given the fixture opens',
                icon: 'NAVIGATION',
                parameters: [],
                invocation: invoke('browser.navigation.goto', { url: '/' }),
              },
              {
                order: 2,
                nodeId: ids[1],
                label: 'Check one',
                gherkinStep: 'Then the title is Synthetic',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invoke('browser.browser.assertion.assert.page.title', { expected: 'Synthetic' }),
              },
              {
                order: 3,
                nodeId: ids[2],
                label: 'Check two',
                gherkinStep: 'Then the title remains Synthetic',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invoke('browser.browser.assertion.assert.page.title', { expected: 'Synthetic' }),
              },
            ],
            flowBlocks: [{ id: randomUUID(), name: 'Checkout checks', nodeIds: [ids[1], ids[2]] }],
          },
          projectId,
          'person',
        ),
      )
      const selection = await client.testCase.findUniqueOrThrow({
        where: { id: made.id },
        include: { steps: { orderBy: { order: 'asc' } } },
      })
      const base = { projectId, caseId: made.id, expectedUpdatedAt: selection.updatedAt }
      const grouped = await client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, base))
      const source = grouped.artifact.files.find(f => f.path.startsWith('tests/'))!.source
      expect(source).toContain('Visual group "Checkout checks"')
      expect(grouped.artifact.stepMappings.map(m => m.stepId)).toEqual(selection.steps.map(s => s.id))
      const flow = {
        version: 1,
        setup: [{ kind: 'action', id: 'open', stepId: selection.steps[0].id }],
        body: [
          {
            kind: 'repeat',
            id: 'repeat',
            count: 2,
            children: [{ kind: 'action', id: 'check', stepId: selection.steps[1].id }],
          },
        ],
        teardown: [{ kind: 'action', id: 'cleanup', stepId: selection.steps[2].id }],
      }
      const saved = await client.$transaction(tx =>
        saveIndependentNativeFlow(tx, { ...base, flowText: JSON.stringify(flow) }),
      )
      await expect(
        client.$transaction(tx => saveIndependentNativeFlow(tx, { ...base, flowText: null })),
      ).rejects.toThrow(/changed/)
      const flowSelection = { ...base, expectedUpdatedAt: new Date(saved.updatedAt) }
      const native = await client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, flowSelection))
      expect(native.artifact.stepMappings).toHaveLength(4)
      expect(native.artifact.cases[0].flow?.steps.map(s => s.phase)).toEqual(['setup', 'body', 'body', 'teardown'])
      expect(native.artifactHash).not.toEqual(grouped.artifactHash)
      const repository = new EngineNativeArtifactRepository(client)
      expect(
        await repository.readHistorical({
          projectId,
          engine: grouped.artifact.engine,
          artifactHash: grouped.artifactHash,
        }),
      ).toEqual(grouped)
      if (engine === 'PLAYWRIGHT') {
        vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '0')
        try {
          await expect(previewPlaywrightProject(projectId, client)).rejects.toMatchObject({
            code: 'CONFLICT',
            details: { issues: [expect.objectContaining({ reason: expect.stringContaining('reviewed native source') })] },
          })
        } finally {
          vi.unstubAllEnvs()
        }
      }
      const cleared = await client.$transaction(tx =>
        saveIndependentNativeFlow(tx, { ...flowSelection, flowText: null }),
      )
      const linear = await client.$transaction(tx =>
        prepareSavedNativeScenarioInTransaction(tx, { ...base, expectedUpdatedAt: new Date(cleared.updatedAt) }),
      )
      expect(linear.artifactHash).toEqual(grouped.artifactHash)
      expect(
        await repository.readHistorical({
          projectId,
          engine: native.artifact.engine,
          artifactHash: native.artifactHash,
        }),
      ).toEqual(native)
    }
  } finally {
    await client.$disconnect()
    await rm(dir, { recursive: true, force: true })
  }
}, 120000)
