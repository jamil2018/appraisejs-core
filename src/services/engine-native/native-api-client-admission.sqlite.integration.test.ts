import {
  isIndependentNativePreview,
  isOutsideJourneys,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { nativeAdvancedActionDefinitions } from '@/lib/engine-native/native-action-catalog'
import { computeStepReferenceHash } from '../../../packages/cucumber-runtime/src/step-definitions'
import { saveNativeApiClientConfiguration } from './native-api-client-authoring-service'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'
import { runSavedNativeQualification } from './run-qualification'
import { readNativeApiClientManifest, apiClientIdentityApproval } from '@/lib/engine-native/native-api-client-contract'
import { makeIndependentNativeTargetReview } from '@/lib/engine-native/independent-target'

const declaration = [
  {
    name: 'ownedClient',
    identity: { ref: 'OWNED_TOKEN', kind: 'bearer' },
    requests: [{ method: 'GET', path: '/api/items', queryJson: '{}' }],
  },
]
const token = 'synthetic-owned-test-api-token'
it('persists only reviewed API client references and denies invalid or stale app credential grants before TestRun reservation or network traffic', async () => {
  vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
  vi.stubEnv('APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS', '1')
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-api-client-admission-'))
  const db = path.join(root, 'fixture.db')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  let hits = 0
  const owned = createServer((_req, res) => {
    hits++
    res.writeHead(500).end()
  })
  try {
    await new Promise<void>(resolve => owned.listen(0, '127.0.0.1', resolve))
    const address = owned.address()
    if (!address || typeof address === 'string') throw Error('Owned fixture unavailable.')
    const baseUrl = 'http://127.0.0.1:' + address.port + '/'
    await ensureBuiltInStepDefinitionReadiness(client)
    for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'api-admission:' + engine,
        fingerprint: 'api-admission:' + engine,
        displayName: 'Owned ' + engine,
        automationFramework: engine,
      })
      const environment = await client.environment.create({
        data: { targetProjectId: project.id, name: 'Owned fixture', baseUrl },
      })
      const fixtureModule = await client.module.create({ data: { targetProjectId: project.id, name: 'Owned module' } })
      const suite = await client.testSuite.create({
        data: { targetProjectId: project.id, moduleId: fixtureModule.id, name: 'Owned API suite' },
      })
      const definition = nativeAdvancedActionDefinitions.find(d => d.identity.id === 'api.request.get')!
      const authored = await client.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Owned API',
            description: 'reviewed fixture',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                label: 'Read owned items',
                gherkinStep: 'Read reviewed API items',
                icon: 'VALIDATION',
                parameters: [],
                invocation: {
                  step: {
                    id: definition.identity.id,
                    version: definition.identity.version,
                    definitionHash: computeStepReferenceHash(definition),
                  },
                  inputs: {
                    path: '/api/items',
                    queryJson: '{}',
                    headersJson: '{}',
                    clientRef: 'ownedClient',
                    responseName: 'items',
                  },
                },
              },
            ],
          },
          project.id,
          'person',
        ),
      )
      await client.testSuite.update({ where: { id: suite.id }, data: { testCases: { connect: { id: authored.id } } } })
      const original = await client.testCase.findUniqueOrThrow({ where: { id: authored.id } })
      // Before a project's first Journey, independent preview permits editing without the outsideJourneys flag.
      expect(await isOutsideJourneys(client, project.id, { kind: 'TEST_CASE', resourceId: original.id })).toBe(false)
      expect(await isIndependentNativePreview(client, project.id, original.id)).toBe(true)
      const selection = { projectId: project.id, caseId: original.id, expectedUpdatedAt: original.updatedAt }
      const save = (configuration: unknown, selected = selection) =>
        client.$transaction(tx =>
          saveNativeApiClientConfiguration(tx, {
            ...selected,
            configuration: configuration === null ? null : JSON.stringify(configuration),
          }),
        )
      await expect(save([{ ...declaration[0], token }])).rejects.toThrow()
      await expect(
        save([{ ...declaration[0], requests: [{ method: 'GET', path: '/api/other', queryJson: '{}' }] }]),
      ).rejects.toThrow()
      await expect(save(declaration, { ...selection, projectId: randomUUID() })).rejects.toThrow()
      await save(declaration)
      await expect(save(declaration)).rejects.toThrow()
      const current = await client.testCase.findUniqueOrThrow({ where: { id: original.id } })
      expect(JSON.stringify(current).includes(token)).toBe(false)
      const fresh = { ...selection, expectedUpdatedAt: current.updatedAt }
      const retained = await client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, fresh))
      expect(retained.artifact.engine).toBe(engine.toLowerCase())
      expect(JSON.stringify(retained).includes(token)).toBe(false)
      const manifest = readNativeApiClientManifest(retained.artifact.files)!
      expect(manifest.cases[0].apiClients).toEqual(declaration)
      const scope = { projectId: project.id, artifactHash: retained.artifactHash, baseUrl }
      const target = makeIndependentNativeTargetReview({
        version: 1,
        projectId: project.id,
        environmentId: environment.id,
        scopeVersion: environment.scopeVersion,
        baseUrl,
        engine: retained.artifact.engine,
        artifactHash: retained.artifactHash,
        allowDataChanges: true,
      })
      const grant = {
        approvalHash: apiClientIdentityApproval(scope, manifest).hash,
        values: [{ ref: 'OWNED_TOKEN', kind: 'bearer' as const, token }],
      }
      const admit = (overrides: Partial<Parameters<typeof runSavedNativeQualification>[0]> = {}) =>
        runSavedNativeQualification({
          client,
          ...fresh,
          artifactHash: retained.artifactHash,
          requestId: randomUUID(),
          independentTargetHash: target.hash,
          approveDataChanges: true,
          managedRoot: path.join(root, 'runs'),
          createQualificationTestRun: true,
          runSelection: {
            name: 'Denied credential run',
            environmentId: environment.id,
            membership: [{ testCaseId: original.id, testSuiteId: suite.id }],
            tagIds: [],
          },
          ...overrides,
        })
      const checkDenied = async () => {
        expect(await client.testRun.count({ where: { targetProjectId: project.id } })).toBe(0)
        expect(await client.engineNativeQualificationReceipt.count({ where: { targetProjectId: project.id } })).toBe(0)
        expect(hits).toBe(0)
      }
      await expect(admit()).rejects.toThrow(/identity|identities|grant|approval/i)
      await checkDenied()
      await expect(
        admit({ apiClientIdentities: { ...grant, approvalHash: 'sha256:' + '0'.repeat(64) } }),
      ).rejects.toThrow(/approval/)
      await checkDenied()
      await expect(
        admit({ apiClientIdentities: { ...grant, values: [{ ref: 'OTHER_TOKEN', kind: 'bearer', token }] } }),
      ).rejects.toThrow(/approval/)
      await checkDenied()
      await expect(admit({ apiClientIdentities: grant, approveDataChanges: false })).rejects.toThrow(/approval/)
      await checkDenied()
      await expect(
        admit({ apiClientIdentities: grant, independentTargetHash: 'sha256:' + '1'.repeat(64) }),
      ).rejects.toThrow(/review/i)
      await checkDenied()
      await save(null, fresh)
      await expect(admit({ apiClientIdentities: grant })).rejects.toThrow(/changed/)
      await checkDenied()
      expect(
        (await client.testCase.findUniqueOrThrow({ where: { id: original.id } })).nativeApiClientResourceJson,
      ).toBeNull()
    }
  } finally {
    owned.closeAllConnections()
    if (owned.listening) await new Promise<void>(resolve => owned.close(() => resolve()))
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
    vi.unstubAllEnvs()
  }
}, 120000)
