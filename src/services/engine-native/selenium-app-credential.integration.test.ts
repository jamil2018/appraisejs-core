import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
} from './saved-scenario-source'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { exportRetainedNativeArtifact } from '@/lib/engine-native/export'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { runSavedNativeQualification, startSavedNativeQualification } from './run-qualification'
import { readLatestNativeQualification } from './qualification-history'
import { requestNativeFixtureRunCancellation } from './native-test-run-stop'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'

const exec = promisify(execFile)
const ioEngine = process.env.APPRAISE_NATIVE_APP_CREDENTIAL_PROOF
it.runIf(process.platform !== 'win32' && ioEngine === '1')(
  'prepares actual saved Actions then runs and exports the identical native artifact through Appraise owned supervision',
  async () => {
    const engine = 'selenium' as const
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-managed-native-'))
    const db = path.join(root, 'fixture.db')
    await copyMigratedTestDatabase(db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    const password = 'SYNTHETIC-APP-ONLY-' + randomUUID()
    vi.stubEnv('APPRAISE_SE_OWNED_FIXTURE_PASSWORD', password)
    const checksum = (value: string) =>
      Array.from(value).reduce((hash, ch) => Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261)
    const expected = checksum(password)
    let title = 'Checkout'
    let hold = false
    let heldRequest = false
    let triggerWrite = false
    let targetWrites = 0
    const server = createServer((request, res) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') targetWrites++
      res.writeHead(200, { 'Content-Type': 'text/html' })
      if (hold) {
        heldRequest = true
        res.write('<!doctype html><title>Checkout</title>')
        return
      }
      res.end(
        '<!doctype html><title>' +
          title +
          '</title><h1 id="status">' +
          title +
          '</h1><input type="password" id="shipping" />' +
          '<script>document.querySelector("#shipping").addEventListener("input",e=>{const h=Array.from(e.target.value).reduce((a,c)=>Math.imul(a^c.charCodeAt(0),16777619)>>>0,2166136261);document.querySelector("#status").textContent=h===' +
          expected +
          '?"Checkout":"Rejected"})</script>' +
          (triggerWrite
            ? '<script>document.querySelector("#shipping").addEventListener("input",()=>fetch("/write",{method:"POST",body:"synthetic"}).catch(()=>{}))</script>'
            : ''),
      )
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
        automationFramework: 'SELENIUM',
      })
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_MANAGED_POLICY', '1')
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_CREDENTIAL_QUALIFICATION', '1')
      vi.stubEnv('APPRAISE_NATIVE_FIXTURE_ORIGIN', baseUrl)
      const environment = await client.environment.create({
        data: {
          name: 'Fixture',
          baseUrl,
          targetProjectId: project.id,
          credentialState: 'REFERENCE_CONFIGURED',
          passwordEnvironmentVariable: 'APPRAISE_SE_OWNED_FIXTURE_PASSWORD',
        },
      })
      const locator = await client.locator.create({
        data: { name: 'Shipping control', value: '#shipping', targetProjectId: project.id },
      })
      const statusLocator = await client.locator.create({
        data: { name: 'Checkout status', value: '#status', targetProjectId: project.id },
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
                label: 'Fill configured field',
                gherkinStep: 'When credential is entered',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invocation('browser.forms.fill.configured.credential', { target: locator.id }),
              },
              {
                order: 3,
                label: 'Check title',
                gherkinStep: 'Then title is Checkout',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invocation('browser.text.assertion.assert.element.equals.text', {
                  elementName: statusLocator.id,
                  shouldEqual: true,
                  elementText: 'Checkout',
                }),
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
      // Verify the actual exported archive contains exactly the reviewed source.
      for (const file of await repository.files(scope)) {
        const extracted = await exec('unzip', ['-p', zipPath, file.path], { encoding: 'buffer' })
        expect(extracted.stdout).toEqual(file.bytes)
      }
      await client.environment.update({ where: { id: environment.id }, data: { passwordEnvironmentVariable: 'PATH' } })
      await expect(
        runSavedNativeQualification({
          client,
          createQualificationTestRun: true,
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: saved.updatedAt,
          artifactHash: prepared.artifactHash,
          requestId: randomUUID(),
          managedRoot: path.join(root, 'runs'),
        }),
      ).rejects.toThrow('private runtime credential reference')
      expect(await client.testRun.count({ where: { targetProjectId: project.id } })).toBe(0)
      await client.environment.update({
        where: { id: environment.id },
        data: { passwordEnvironmentVariable: 'APPRAISE_SE_OWNED_FIXTURE_PASSWORD' },
      })
      for (const correct of [true, false]) {
        vi.stubEnv('APPRAISE_SE_OWNED_FIXTURE_PASSWORD', correct ? password : 'SYNTHETIC-WRONG-' + randomUUID())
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
        const beforeReview = await client.testRun.count({ where: { targetProjectId: project.id } })
        await expect(
          runSavedNativeQualification({ ...selection, requireCredentialTargetReview: true }),
        ).rejects.toThrow(/credential environment changed/)
        expect(await client.testRun.count({ where: { targetProjectId: project.id } })).toBe(beforeReview)
        const launched = await runSavedNativeQualification(selection)
        const result = launched.result
        const receipt = await client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: launched.id } })
        expect(receipt.status, receipt.errorMessage ?? '').toBe('COMPLETED')
        expect(receipt.policyScope).toBe('http-loopback-credential-dom-v1')
        expect(receipt.credentialIssueHash).toMatch(/^sha256:[a-f0-9]{64}$/)
        expect(receipt.reportText?.includes(password)).toBe(false)
        expect(JSON.stringify(receipt).includes(password)).toBe(false)
        expect(await client.engineNativeCredentialIssue.count({ where: { qualificationReceiptId: receipt.id } })).toBe(
          1,
        )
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
        await client.engineNativeCredentialIssue.update({
          where: { qualificationReceiptId: receipt.id },
          data: { issueHash: 'sha256:' + '0'.repeat(64) },
        })
        expect(await summarizeRunEvidence(run.runId, client)).toMatchObject({ grade: 'invalid' })
        expect(await readLatestNativeQualification(client, project.id, saved.id)).toMatchObject({ status: 'ERROR' })
        await client.engineNativeCredentialIssue.update({
          where: { qualificationReceiptId: receipt.id },
          data: { issueHash: receipt.credentialIssueHash! },
        })
        expect(await summarizeRunEvidence(run.runId, client)).toMatchObject({ grade: 'valid' })
      }
      expect((await exportRetainedNativeArtifact(scope)).equals(zip)).toBe(true)

      expect((await exportRetainedNativeArtifact(scope)).equals(zip)).toBe(true)
      expect(zip.includes(Buffer.from(password))).toBe(false)
      vi.stubEnv('APPRAISE_SE_OWNED_FIXTURE_PASSWORD', password)
      triggerWrite = true
      title = 'Checkout'
      const deniedRequestId = randomUUID()
      await expect(
        runSavedNativeQualification({
          client,
          createQualificationTestRun: true,
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: saved.updatedAt,
          artifactHash: prepared.artifactHash,
          requestId: deniedRequestId,
          managedRoot: path.join(root, 'runs'),
        }),
      ).rejects.toThrow('Native credential qualification did not complete')
      const denied = await client.engineNativeQualificationReceipt.findUniqueOrThrow({
        where: { targetProjectId_requestId: { targetProjectId: project.id, requestId: deniedRequestId } },
        include: { testRun: true },
      })
      expect(denied.status).toBe('ERROR')
      expect(denied.testRun?.result).toBe('BLOCKED')
      expect(targetWrites).toBe(0)
      triggerWrite = false
      hold = true
      const start = await startSavedNativeQualification({
        client,
        createQualificationTestRun: true,
        projectId: project.id,
        caseId: saved.id,
        expectedUpdatedAt: saved.updatedAt,
        artifactHash: prepared.artifactHash,
        requestId: randomUUID(),
        managedRoot: path.join(root, 'runs'),
      })
      await vi.waitFor(
        async () => {
          const receipt = await client.engineNativeQualificationReceipt.findUniqueOrThrow({
            where: { testRunId: start.id },
          })
          expect(receipt.ownedProcessGroupId).toBeTruthy()
          expect(heldRequest).toBe(true)
        },
        { timeout: 60000, interval: 100 },
      )
      await requestNativeFixtureRunCancellation(client, start.id)
      await vi.waitFor(
        async () => {
          const run = await client.testRun.findUniqueOrThrow({ where: { id: start.id } })
          expect(run.status).toBe('CANCELLED')
        },
        { timeout: 30000, interval: 100 },
      )
      const cancelledReceipt = await client.engineNativeQualificationReceipt.findUniqueOrThrow({
        where: { testRunId: start.id },
      })
      expect(cancelledReceipt.credentialIssueHash).toBeNull()
      expect(
        await client.engineNativeCredentialIssue.count({ where: { qualificationReceiptId: cancelledReceipt.id } }),
      ).toBe(0)
      expect(targetWrites).toBe(0)
    } finally {
      vi.unstubAllEnvs()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await client.$disconnect()
      await rm(root, { recursive: true, force: true })
    }
  },
  300000,
)
