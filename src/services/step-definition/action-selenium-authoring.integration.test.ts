import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { customSeleniumFixture } from '@/lib/engine-native/selenium-custom-fixture'
import { prepareSeleniumArtifact } from '@/lib/engine-native/selenium'
import { parseSeleniumNativeResult } from '@/lib/engine-native/selenium-result'
import {
  computeStepReferenceHash,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { StepDefinitionRegistryService } from './step-definition-registry-service'
import { StepDefinitionExtensionService } from './step-definition-extension-service'

const exec = promisify(execFile)
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)(
  'trials and publishes exact native Selenium Action bytes, rejects foreign review evidence, and executes managed/export copies',
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'selenium-authoring-'))
    const dbPath = path.join(root, 'fixture.db')
    await copyMigratedTestDatabase(dbPath)
    const database = new PrismaClient({ datasources: { db: { url: 'file:' + dbPath } } })
    const registry = new StepDefinitionRegistryService(database)
    const extensions = new StepDefinitionExtensionService(database, path.join(root, 'staging'))
    let shipping = '$10'
    let requests = 0
    const server = createServer((_, response) => {
      requests++
      response.setHeader('Content-Type', 'text/html')
      response.end('<!doctype html><title>Shipping fixture</title><h1 id="shipping">' + shipping + '</h1>')
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      const project = await database.targetProject.create({
        data: {
          kind: 'LOCAL_WORKSPACE',
          canonicalIdentity: 'selenium-authoring',
          fingerprint: 'selenium-authoring',
          displayName: 'Selenium fixture',
          automationFramework: 'SELENIUM',
        },
      })
      const environment = await database.environment.create({
        data: { name: 'Local', baseUrl, targetProjectId: project.id },
      })
      const locator = await database.locator.create({
        data: { name: 'shipping', value: '#shipping', targetProjectId: project.id },
      })
      const target = { projectId: project.id, environmentId: environment.id, path: '/' }
      const { extension, plan } = customSeleniumFixture()
      const definition: StepDefinition = {
        ...extension.definition,
        identity: { ...extension.definition.identity, status: 'draft' },
      }
      const draft = await registry.createDraft(definition)
      const value = {
        automationFramework: 'SELENIUM',
        handlerSource: extension.source,
        examples: [{ name: 'Shipping', inputs: { target: locator.id, expected: 'Free' } }],
      }
      const saved = await extensions.saveDraftArtifact(draft.id, draft.revision, value)
      expect(saved.automationFramework).toBe('SELENIUM')
      expect(saved.contractSource).toContain('driver: WebDriver')
      expect(JSON.parse(saved.manifestJson)).toMatchObject({ automationFramework: 'SELENIUM' })
      const compiled = await extensions.compileDraftArtifact(draft.id, draft.revision)
      expect(compiled.diagnostics).toEqual([])
      expect(compiled.conformance.passed).toBe(false)
      await expect(registry.issueHumanReviewReceipt(draft.id, compiled.revision)).rejects.toThrow()
      await expect(
        extensions.tryDraftArtifact(draft.id, compiled.revision, target, undefined, { holdChanges: true }),
      ).rejects.toThrow(/held writes/)
      expect(requests).toBe(0)
      await database.targetProject.update({ where: { id: project.id }, data: { automationFramework: 'PLAYWRIGHT' } })
      await expect(extensions.tryDraftArtifact(draft.id, compiled.revision, target)).rejects.toThrow(/engine/)
      await database.targetProject.update({ where: { id: project.id }, data: { automationFramework: 'SELENIUM' } })
      await expect(
        extensions.saveDraftArtifact(draft.id, compiled.revision, { ...value, automationFramework: 'PLAYWRIGHT' }),
      ).rejects.toThrow(/change its reviewed engine/)
      const failed = await extensions.tryDraftArtifact(draft.id, compiled.revision, target)
      expect(failed.diagnostics).toEqual([])
      expect(failed.conformance.passed).toBe(false)
      expect(failed.tries?.[0]?.error).toContain('$10')
      await expect(registry.issueHumanReviewReceipt(draft.id, failed.revision)).rejects.toThrow()
      shipping = 'Free'
      let passed = await extensions.tryDraftArtifact(draft.id, failed.revision, target)
      expect(passed.diagnostics).toEqual([])
      expect(passed.conformance).toMatchObject({
        passed: true,
        automationFramework: 'SELENIUM',
        trial: 'native-webdriver-isolated-v1',
      })
      expect(passed.tries?.[0]).toMatchObject({ passed: true, url: baseUrl + '/' })
      const currentDefinition = JSON.parse(
        (await database.stepDefinitionDraft.findUniqueOrThrow({ where: { id: draft.id } })).draftJson,
      ) as StepDefinition
      const revised = await registry.updateDraft(draft.id, passed.revision, {
        ...currentDefinition,
        inputs: currentDefinition.inputs.map(input =>
          input.name === 'expected'
            ? { ...input, constraints: { ...(input.constraints ?? {}), pattern: '^Paid$' } }
            : input,
        ),
      })
      const beforeStaleTrial = requests
      await expect(extensions.tryDraftArtifact(draft.id, revised.revision, target)).rejects.toThrow(
        /definition or source changed/,
      )
      expect(requests).toBe(beforeStaleTrial)
      const invalidatedArtifact = await database.stepDefinitionDraftArtifact.findUniqueOrThrow({
        where: { draftId: draft.id },
      })
      expect(invalidatedArtifact.compiledSource).toBeNull()
      expect(invalidatedArtifact.conformanceHash).toBeNull()
      await expect(registry.issueHumanReviewReceipt(draft.id, revised.revision)).rejects.toThrow(
        /must compile and pass conformance/,
      )
      const restored = await registry.updateDraft(draft.id, revised.revision, currentDefinition)
      await extensions.saveDraftArtifact(draft.id, restored.revision, value)
      passed = await extensions.tryDraftArtifact(draft.id, restored.revision, target)
      expect(passed.conformance.passed).toBe(true)
      await database.stepDefinitionDraftArtifact.update({
        where: { draftId: draft.id },
        data: { automationFramework: 'PLAYWRIGHT' },
      })
      await expect(registry.issueHumanReviewReceipt(draft.id, passed.revision)).rejects.toThrow(/Selenium/)
      await database.stepDefinitionDraftArtifact.update({
        where: { draftId: draft.id },
        data: { automationFramework: 'SELENIUM' },
      })
      await registry.issueHumanReviewReceipt(draft.id, passed.revision)
      await registry.publishDraft({ draftId: draft.id, expectedRevision: passed.revision })
      const row = await database.stepReviewedExtension.findUniqueOrThrow({
        where: { id_version: { id: extension.action.id, version: extension.action.version } },
      })
      expect(row).toMatchObject({
        automationFramework: 'SELENIUM',
        source: extension.source,
        compiledSource: passed.compiledSource,
        sourceHash: passed.sourceHash,
        compiledHash: passed.compiledHash,
        conformanceHash: passed.conformanceHash,
      })
      const published = await database.stepDefinition.findUniqueOrThrow({
        where: { id_version: { id: extension.action.id, version: extension.action.version } },
      })
      const ready: StepDefinition = JSON.parse(published.definitionJson)
      const action = {
        id: ready.identity.id,
        version: ready.identity.version,
        definitionHash: computeStepReferenceHash(ready),
      }
      const artifact = prepareSeleniumArtifact({
        ...plan,
        cases: plan.cases.map(c => ({
          ...c,
          steps: c.steps.map(step =>
            step.stepId === 'assert-shipping'
              ? {
                  ...step,
                  reviewedExtension: true,
                  action,
                  inputs: { ...step.inputs, expected: 'Free', target: locator.id },
                }
              : step,
          ),
        })),
        reviewedExtensions: [
          {
            ...extension,
            definition: ready,
            action,
            source: row.source,
            compiledSource: row.compiledSource,
            sourceHash: row.sourceHash,
            compiledHash: row.compiledHash,
            artifactHash: row.artifactHash,
            locatorBindings: { [locator.id]: '#shipping' },
          },
        ],
      })
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const target = path.join(cwd, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const run = () =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: { ...process.env, APPRAISE_BASE_URL: baseUrl, APPRAISE_ALLOW_CHANGES: 'true' },
            timeout: 45000,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        const parse = (run: { code: number; stdout: string }) =>
          parseSeleniumNativeResult({
            exitCode: run.code,
            reportText: run.stdout,
            expectedCases: [{ caseId: 'shipping', stepIds: ['open', 'assert-shipping'] }],
          })
        shipping = 'Free'
        const good = await run()
        expect(good.code, good.stdout + good.stderr).toBe(0)
        expect(parse(good).cases[0]?.status).toBe('passed')
        shipping = '$10'
        const bad = await run()
        expect(bad.code, bad.stdout + bad.stderr).toBe(1)
        expect(parse(bad).cases[0]?.status).toBe('failed')
        expect(
          await readFile(path.join(cwd, artifact.files.find(file => file.path.endsWith('/handler.mjs'))!.path), 'utf8'),
        ).toBe(row.compiledSource)
      }
    } finally {
      await database.$disconnect()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)

it('compiles native Selenium authoring against isolated types without awarding untried review evidence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'selenium-compile-'))
  const dbPath = path.join(root, 'fixture.db')
  await copyMigratedTestDatabase(dbPath)
  const database = new PrismaClient({ datasources: { db: { url: 'file:' + dbPath } } })
  const registry = new StepDefinitionRegistryService(database)
  const extensions = new StepDefinitionExtensionService(database, path.join(root, 'staging'))
  try {
    const { extension } = customSeleniumFixture()
    const draft = await registry.createDraft({
      ...extension.definition,
      identity: { ...extension.definition.identity, status: 'draft' },
    })
    await extensions.saveDraftArtifact(draft.id, draft.revision, {
      automationFramework: 'SELENIUM',
      handlerSource: extension.source,
      examples: [{ name: 'shipping', inputs: { target: 'shipping', expected: 'Free' } }],
    })
    const compiled = await extensions.compileDraftArtifact(draft.id, draft.revision)
    expect(compiled.diagnostics).toEqual([])
    expect(compiled.compiledSource).toBe(extension.compiledSource)
    expect(compiled.conformance.passed).toBe(false)
    await expect(registry.issueHumanReviewReceipt(draft.id, compiled.revision)).rejects.toThrow()
    const current = JSON.parse(
      (await database.stepDefinitionDraft.findUniqueOrThrow({ where: { id: draft.id } })).draftJson,
    ) as StepDefinition
    const revised = await registry.updateDraft(draft.id, compiled.revision, {
      ...current,
      inputs: current.inputs.map(input =>
        input.name === 'expected' ? { ...input, constraints: { pattern: '^Paid$' } } : input,
      ),
    })
    await expect(extensions.compileDraftArtifact(draft.id, revised.revision)).rejects.toThrow(
      /definition or source changed/,
    )
  } finally {
    await database.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
}, 60000)
