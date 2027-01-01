import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import {
  prepareSavedNativeScenarioInTransaction,
  prepareSavedNativeSelectionInTransaction,
} from './saved-scenario-source'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { runSavedNativeQualification, startSavedNativeQualification } from './run-qualification'
import { readLatestNativeQualification } from './qualification-history'
import { requestNativeFixtureRunCancellation } from './native-test-run-stop'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'

const exec = promisify(execFile)
const ioEngine = process.env.APPRAISE_NATIVE_MANAGED_ENGINE
it.runIf(
  (process.platform !== 'win32' || process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION === '1') &&
    (ioEngine === 'playwright' || ioEngine === 'selenium'),
)(
  'prepares actual saved Actions then runs and exports the identical native artifact through Appraise owned supervision',
  async () => {
    const engine = ioEngine as 'playwright' | 'selenium'
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-managed-native-'))
    const db = path.join(root, 'fixture.db')
    await copyMigratedTestDatabase(db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    let title = 'Checkout'
    let hold = false
    let heldRequest = false
    const server = createServer((_, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      if (hold) {
        heldRequest = true
        res.write('<!doctype html><title>Checkout</title>')
        return
      }
      res.end('<!doctype html><title>' + title + '</title><h1>Checkout</h1><input id="shipping" />')
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('No fixture address.')
      const baseUrl = 'http://127.0.0.1:' + address.port
      await ensureBuiltInStepDefinitionReadiness(client)
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'managed-native:' + engine,
        fingerprint: 'sha256:managed-native:' + engine,
        displayName: engine,
        automationFramework: engine === 'playwright' ? 'PLAYWRIGHT' : 'SELENIUM',
      })
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
      vi.stubEnv('APPRAISE_NATIVE_FIXTURE_ORIGIN', baseUrl)
      const environment = await client.environment.create({
        data: { name: 'Fixture', baseUrl, targetProjectId: project.id },
      })
      const locator = await client.locator.create({
        data: { name: 'Shipping control', value: '#shipping', targetProjectId: project.id },
      })
      const invocation = (id: string, inputs: Record<string, string | boolean>) => {
        const d = builtInStepDefinitions.find(d => d.identity.id === id)!
        return {
          step: { id, version: d.identity.version, definitionHash: computeStepReferenceHash(d) },
          inputs,
        }
      }
      const made = await client.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Checkout title',
            description: 'Synthetic fixture',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                label: 'Open checkout',
                gherkinStep: 'Given checkout is open',
                icon: 'NAVIGATION',
                parameters: [],
                invocation: invocation('browser.navigation.goto', { url: '/checkout' }),
              },
              {
                order: 2,
                label: 'Check shipping input',
                gherkinStep: 'Then shipping is enabled',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invocation('browser.element.state.assertion.assert.element.enabled', {
                  elementName: locator.id,
                  expected: true,
                }),
              },
              {
                order: 3,
                label: 'Check title',
                gherkinStep: 'Then title is Checkout',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invocation('browser.browser.assertion.assert.page.title', { expected: 'Checkout' }),
              },
            ],
          },
          project.id,
          'person',
        ),
      )
      const saved = await client.testCase.findUniqueOrThrow({
        where: { id: made.id },
        include: { steps: { orderBy: { order: 'asc' } } },
      })
      const prepared = await client.$transaction(tx =>
        prepareSavedNativeScenarioInTransaction(tx, {
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: saved.updatedAt,
        }),
      )
      const repository = new EngineNativeArtifactRepository(client)
      const scope = { repository, projectId: project.id, engine, artifactHash: prepared.artifactHash }
      const zip = await exportRetainedNativeArtifact(scope)
      const zipPath = path.join(root, 'export.zip')
      await writeFile(zipPath, zip)
      // Verify the actual exported archive contains exactly the reviewed source,
      // using the normal platform archive reader (Windows bsdtar reads ZIP).
      if (process.platform === 'win32') {
        const extracted = path.join(root, 'extracted')
        await mkdir(extracted)
        await exec('tar.exe', ['-xf', zipPath, '-C', extracted])
        for (const file of await repository.files(scope))
          expect(await readFile(path.join(extracted, file.path))).toEqual(file.bytes)
      } else {
        for (const file of await repository.files(scope)) {
          const extracted = await exec('unzip', ['-p', zipPath, file.path], { encoding: 'buffer' })
          expect(extracted.stdout).toEqual(file.bytes)
        }
      }
      for (const correct of [true, false]) {
        title = correct ? 'Checkout' : 'Wrong title'
        const selection = {
          client,
          createQualificationTestRun: true,
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: saved.updatedAt,
          artifactHash: prepared.artifactHash,
          requestId: randomUUID(),
          managedRoot: path.join(root, 'runs'),
        }
        const launched = await runSavedNativeQualification(selection)
        const result = launched.result
        const receipt = await client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: launched.id } })
        expect(receipt.status).toBe('COMPLETED')
        expect(launched.testRunRunId).toBeTruthy()
        expect(receipt.exitCode).toBe(correct ? 0 : 1)
        expect(JSON.parse(receipt.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        expect(await readLatestNativeQualification(client, project.id, saved.id)).toMatchObject({
          id: launched.id,
          result,
        })
        await expect(runSavedNativeQualification(selection)).rejects.toThrow(/already submitted/)
        expect(result.cases).toHaveLength(1)
        expect(result.cases[0].caseId).toBe(saved.id)
        expect(result.cases[0].status).toBe(correct ? 'passed' : 'failed')
        expect(result.cases[0].steps.map(s => s.stepId)).toEqual(saved.steps.map(s => s.id))
        expect(result.cases[0].steps.map(s => s.status)).toEqual(['passed', 'passed', correct ? 'passed' : 'failed'])
        const run = await client.testRun.findUniqueOrThrow({
          where: { runId: launched.testRunRunId! },
          include: {
            reports: {
              include: { features: { include: { scenarios: { include: { steps: { orderBy: { order: 'asc' } } } } } } },
            },
            testCases: true,
          },
        })
        expect(run).toMatchObject({
          status: 'COMPLETED',
          result: correct ? 'PASSED' : 'FAILED',
          evidenceHealth: 'valid',
        })
        expect(run.reports).toHaveLength(1)
        const steps = run.reports[0].features[0].scenarios[0].steps
        expect(steps.map(s => s.matchLocation)).toEqual(saved.steps.map(s => 'native:' + s.id))
        expect(steps.map(s => s.status)).toEqual(['PASSED', 'PASSED', correct ? 'PASSED' : 'FAILED'])
        expect(await summarizeRunEvidence(run.runId, client)).toMatchObject({
          grade: 'valid',
          counts: { expectedTestCases: 1, matchedScenarios: 1, steps: 3 },
        })
        await client.reportStep.update({ where: { id: steps[2].id }, data: { status: correct ? 'FAILED' : 'PASSED' } })
        expect(await summarizeRunEvidence(run.runId, client)).toMatchObject({
          grade: 'invalid',
          evidenceHealth: 'invalid_stale_runtime',
        })
        await client.reportStep.update({ where: { id: steps[2].id }, data: { status: correct ? 'PASSED' : 'FAILED' } })
        expect(await summarizeRunEvidence(run.runId, client)).toMatchObject({ grade: 'valid' })
      }
      expect((await exportRetainedNativeArtifact(scope)).equals(zip)).toBe(true)
      expect(await client.engineNativeQualificationReceipt.count()).toBe(2)
      // Explicit group-source review produces one versioned native package for the chosen scenarios.
      const second = await client.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Independent changed title',
            description: 'Owned fixture',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                label: 'Open checkout',
                gherkinStep: 'Given checkout is open',
                icon: 'NAVIGATION',
                parameters: [],
                invocation: invocation('browser.navigation.goto', { url: '/checkout' }),
              },
              {
                order: 2,
                label: 'Check changed title',
                gherkinStep: 'Then title is Changed',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invocation('browser.browser.assertion.assert.page.title', { expected: 'Changed' }),
              },
            ],
          },
          project.id,
          'person',
        ),
      )
      const testModule = await client.module.create({ data: { name: 'Checkout', targetProjectId: project.id } })
      const suite = await client.testSuite.create({
        data: {
          name: 'Checkout suite',
          targetProjectId: project.id,
          moduleId: testModule.id,
          testCases: { connect: [{ id: saved.id }, { id: second.id }] },
        },
      })
      const groupCases = await Promise.all(
        [saved.id, second.id].map(async caseId => ({
          caseId,
          expectedUpdatedAt: (await client.testCase.findUniqueOrThrow({ where: { id: caseId } })).updatedAt,
        })),
      )
      const group = await client.$transaction(tx =>
        prepareSavedNativeSelectionInTransaction(tx, { projectId: project.id, cases: groupCases }),
      )
      const groupScope = { ...scope, artifactHash: group.artifactHash }
      const groupZip = await exportRetainedNativeArtifact(groupScope)
      title = 'Checkout'
      const grouped = await startSavedNativeQualification({
        client,
        createQualificationTestRun: true,
        projectId: project.id,
        ...groupCases[0],
        additionalCases: groupCases.slice(1),
        artifactHash: group.artifactHash,
        requestId: randomUUID(),
        managedRoot: path.join(root, 'runs'),
        runSelection: {
          name: 'Reviewed native group run',
          environmentId: environment.id,
          membership: groupCases.map(c => ({ testCaseId: c.caseId, testSuiteId: suite.id })),
          tagIds: [],
        },
      })
      const pendingGroup = await client.testRun.findUniqueOrThrow({ where: { id: grouped.id } })
      expect(pendingGroup.status).toBe('RUNNING')
      const groupDeadline = Date.now() + 180000
      while (Date.now() < groupDeadline) {
        const current = await client.testRun.findUniqueOrThrow({ where: { id: grouped.id }, select: { status: true } })
        if (current.status === 'COMPLETED') break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      const groupRun = await client.testRun.findUniqueOrThrow({
        where: { id: grouped.id },
        include: { testCases: true, engineNativeQualification: true },
      })
      expect(
        JSON.parse(groupRun.engineNativeQualification!.resultJson!).cases.map((c: { status: string }) => c.status),
      ).toEqual(['passed', 'failed'])
      expect(groupRun).toMatchObject({ status: 'COMPLETED', result: 'FAILED', evidenceHealth: 'valid' })
      expect(groupRun.testCases).toHaveLength(2)
      expect(await summarizeRunEvidence(groupRun.runId, client)).toMatchObject({
        grade: 'valid',
        counts: { expectedTestCases: 2, matchedScenarios: 2, steps: 5 },
      })
      expect(await exportRetainedNativeArtifact(groupScope)).toEqual(groupZip)

      if (process.env.APPRAISE_NATIVE_CANCELLATION_PROOF === '1') {
        hold = true
        const requestId = randomUUID()
        const selection = {
          client,
          createQualificationTestRun: true,
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: groupCases[0].expectedUpdatedAt,
          artifactHash: prepared.artifactHash,
          requestId,
          managedRoot: path.join(root, 'runs'),
        }
        const running = runSavedNativeQualification(selection)
        const rejected = expect(running).rejects.toThrow(/cancelled/i)
        const deadline = Date.now() + 120000
        while (!heldRequest && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
        expect(heldRequest).toBe(true)
        const bound = await client.engineNativeQualificationReceipt.findUniqueOrThrow({
          where: { targetProjectId_requestId: { targetProjectId: project.id, requestId } },
        })
        expect(bound.ownedProcessGroupId).not.toBeNull()
        expect(await requestNativeFixtureRunCancellation(client, bound.testRunId!)).toBe(true)
        await rejected
        const cancelled = await client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: bound.id } })
        expect(cancelled.cancelledAt).not.toBeNull()
        expect(JSON.parse(cancelled.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        const run = await client.testRun.findUniqueOrThrow({
          where: { id: bound.testRunId! },
          include: { testCases: true, reports: true },
        })
        expect(run).toMatchObject({
          status: 'CANCELLED',
          result: 'CANCELLED',
          reports: [],
          testCases: [{ status: 'CANCELLED', result: 'UNTESTED' }],
        })
        expect(await summarizeRunEvidence(run.runId, client)).toMatchObject({ grade: 'invalid' })
        await expect(runSavedNativeQualification(selection)).rejects.toThrow(/already submitted/)
      }
    } finally {
      vi.unstubAllEnvs()
      server.closeAllConnections()
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
      await client.$disconnect()
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
