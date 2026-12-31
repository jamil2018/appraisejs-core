import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { StepDefinitionRegistryService } from '@/services/step-definition/step-definition-registry-service'
import { StepDefinitionExtensionService } from '@/services/step-definition/step-definition-extension-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { launchMaterializedNativeQualification } from '@/lib/engine-native/launch'
import { readNativeQualificationResult, verifyHistoricalNativeResult } from '@/lib/engine-native/result'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'

const exec = promisify(execFile)
const definition: StepDefinition = {
  schemaVersion: '1',
  identity: { id: 'custom.checkout.heading', version: '1', status: 'draft' },
  provenance: { creationMethod: 'human-form', createdBy: 'local-user', createdAt: '2026-07-22T00:00:00.000Z' },
  intent: {
    title: 'Check checkout heading',
    description: 'Checks the heading on the checkout page.',
    capabilities: ['browser'],
    searchTerms: ['checkout'],
    examples: ['Check Checkout heading.'],
  },
  inputs: [
    {
      name: 'expected',
      label: 'Expected',
      description: 'Expected heading.',
      type: 'string',
      required: true,
      examples: ['Checkout'],
      aliases: [],
    },
  ],
  outputs: [],
  human: {
    signature: 'checkout heading is {expected}',
    keywordCompatibility: ['Then'],
    parameterBindings: [{ placeholder: 'expected', input: 'expected' }],
    groupId: 'checkout',
  },
  agent: {
    summary: 'Check the checkout heading.',
    usageGuidance: 'Use on the checkout page.',
    examples: [{ intent: 'Check Checkout heading', inputs: { expected: 'Checkout' } }],
  },
  execution: {
    kind: 'reviewed-extension',
    extensionId: 'custom.checkout.heading',
    extensionVersion: '1',
    exportName: 'handler',
    sourceHash: 'sha256:' + '0'.repeat(64),
    compiledHash: 'sha256:' + '0'.repeat(64),
    runtime: 'browser',
  },
  lifecycle: {},
}
const engine = process.env.APPRAISE_NATIVE_MANAGED_ENGINE
it.runIf(engine === 'playwright' || engine === 'selenium')(
  'uses the real author, trial, review and publication service then executes its exact native Action and rejects revoked source',
  async () => {
    if (engine !== 'playwright' && engine !== 'selenium') throw Error('Native engine is required.')
    const automationFramework = engine === 'playwright' ? 'PLAYWRIGHT' : 'SELENIUM'
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-reviewed-action-'))
    const db = path.join(root, 'appraise.db')
    await copyMigratedTestDatabase(db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    let heading = 'Checkout'
    const server = createServer((_, response) =>
      response
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<!doctype html><title>' + heading + '</title><h1>' + heading + '</h1>'),
    )
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw Error('No fixture address')
      const baseUrl = 'http://127.0.0.1:' + addr.port
      await ensureBuiltInStepDefinitionReadiness(client)
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        kind: 'REMOTE_BLACK_BOX',
        fingerprint: 'sha256:native:reviewed:action',
        displayName: 'Native reviewed Action fixture',
        canonicalIdentity: 'native:reviewed:action',
        automationFramework,
      })
      const environment = await client.environment.create({
        data: { name: 'Owned checkout fixture', targetProjectId: project.id, baseUrl },
      })
      const registry = new StepDefinitionRegistryService(client)
      const extensions = new StepDefinitionExtensionService(client, path.join(root, 'draft-artifacts'))
      const draft = await registry.createDraft(definition)
      const original = (
        engine === 'playwright'
          ? [
              "import { expect } from '@playwright/test'",
              "import type { ActionHandler } from './contract.js'",
              'export const handler: ActionHandler = async ({ expected }, { page }) => {',
              "  await expect(page.getByRole('heading')).toHaveText(expected, { timeout: 1000 })",
              '  return {}',
              '}',
            ]
          : [
              "import assert from 'node:assert/strict'",
              "import type { ActionHandler } from './contract.js'",
              'export const handler: ActionHandler = async ({ expected }, { driver }) => {',
              '  assert.equal(await driver.getTitle(), expected)',
              '  return {}',
              '}',
            ]
      ).join('\n')
      await extensions.saveDraftArtifact(draft.id, draft.revision, {
        automationFramework,
        handlerSource: original,
        examples: [{ name: 'Checkout', inputs: { expected: 'Checkout' } }],
      })
      const tried = await extensions.tryDraftArtifact(draft.id, draft.revision, {
        projectId: project.id,
        environmentId: environment.id,
        path: '/checkout',
      })
      expect(tried.diagnostics).toEqual([])
      expect(tried.conformance.passed).toBe(true)
      await registry.issueHumanReviewReceipt(draft.id, tried.revision)
      await registry.publishDraft({ draftId: draft.id, expectedRevision: tried.revision })
      const row = await client.stepDefinition.findUniqueOrThrow({
        where: { id_version: { id: definition.identity.id, version: '1' } },
      })
      const extension = await client.stepReviewedExtension.findUniqueOrThrow({
        where: { id_version: { id: definition.identity.id, version: '1' } },
      })
      expect(extension.automationFramework).toBe(automationFramework)
      const nav = builtInStepDefinitions.find(d => d.identity.id === 'browser.navigation.goto')!
      const scenario = await client.testCase.create({
        data: {
          title: 'Checkout heading',
          description: 'Owned fixture',
          targetProjectId: project.id,
          steps: {
            create: [
              {
                order: 1,
                gherkinStep: 'Given checkout is open',
                label: 'Open checkout',
                icon: 'NAVIGATION',
                invocationJson: JSON.stringify({
                  step: {
                    id: nav.identity.id,
                    version: nav.identity.version,
                    definitionHash: computeStepReferenceHash(nav),
                  },
                  inputs: { url: '/checkout' },
                }),
              },
              {
                order: 2,
                gherkinStep: 'Then checkout heading is Checkout',
                label: 'Check heading',
                icon: 'VALIDATION',
                invocationJson: JSON.stringify({
                  step: {
                    id: row.id,
                    version: row.version,
                    definitionHash: computeStepReferenceHash(JSON.parse(row.definitionJson)),
                  },
                  inputs: { expected: 'Checkout' },
                }),
              },
            ],
          },
        },
        include: { steps: { orderBy: { order: 'asc' } } },
      })
      const selection = { projectId: project.id, caseId: scenario.id, expectedUpdatedAt: scenario.updatedAt }
      const prepared = await client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, selection))
      expect(prepared.artifact.extensions).toMatchObject([
        { id: extension.id, version: extension.version, artifactHash: extension.artifactHash },
      ])
      expect(prepared.artifact.files.some(f => f.path.endsWith('/handler.ts') && f.source === original)).toBe(true)
      expect(
        prepared.artifact.files.some(f => f.path.endsWith('/handler.mjs') && f.source === extension.compiledSource),
      ).toBe(true)
      const repository = new EngineNativeArtifactRepository(client)
      const scope = {
        repository,
        projectId: project.id,
        engine: prepared.artifact.engine,
        artifactHash: prepared.artifactHash,
      }
      const zip = await exportRetainedNativeArtifact(scope)
      const materialized = await materializeRetainedNativeArtifact({ ...scope, managedRoot: path.join(root, 'run') })
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: materialized.root,
        timeout: 120000,
      })
      const run = () =>
        launchMaterializedNativeQualification({
          ...scope,
          materialized,
          baseUrl,
          approvedFixtureOrigin: baseUrl,
          allowFixtureChanges: true,
        })
      const good = await run()
      expect(good.exitCode).toBe(0)
      const goodResult = await readNativeQualificationResult({ repository, projectId: project.id, result: good })
      heading = 'Changed'
      const bad = await run()
      expect(bad.exitCode).not.toBe(0)
      expect(await readNativeQualificationResult({ repository, projectId: project.id, result: bad })).not.toEqual(
        goodResult,
      )
      expect(await exportRetainedNativeArtifact(scope)).toEqual(zip)
      await client.stepReviewedExtension.update({
        where: { id_version: { id: extension.id, version: extension.version } },
        data: { revokedAt: new Date() },
      })
      await expect(exportRetainedNativeArtifact(scope)).rejects.toThrow(/no longer active/)
      await expect(run()).rejects.toThrow(/no longer active/)
      await expect(client.$transaction(tx => prepareSavedNativeScenarioInTransaction(tx, selection))).rejects.toThrow()
      expect(verifyHistoricalNativeResult(await repository.readHistorical(scope), good)).toEqual(goodResult)
    } finally {
      server.close()
      await client.$disconnect()
      await rm(root, { recursive: true, force: true })
    }
  },
  240000,
)
