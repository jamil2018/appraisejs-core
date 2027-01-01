import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { createTestCaseFromInputInTransaction } from '@/services/test-case/test-case-service'
import { prepareSavedNativeScenarioInTransaction } from './saved-scenario-source'
import { makeIndependentNativeTargetReview } from '@/lib/engine-native/independent-target'
import { runSavedNativeQualification } from './run-qualification'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import { requestNativeFixtureRunCancellation } from './native-test-run-stop'

const engine = process.env.APPRAISE_NATIVE_MANAGED_ENGINE
it.runIf(process.platform === 'win32' && (engine === 'playwright' || engine === 'selenium'))(
  'Windows standard native target, exact reviewed data changes, and owned cancel',
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'native-windows-independent-'))
    const db = path.join(dir, 'fixture.db')
    await copyMigratedTestDatabase(db)
    const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
    let writes = 0,
      hold = false,
      hit = false
    const server = createServer((req, res) => {
      if (hold) {
        hit = true
        res.writeHead(200, { 'content-type': 'text/html' }).write('<title>Checkout</title>')
        return
      }
      if (req.method === 'POST' && req.url === '/checkout') {
        writes++
        req.resume()
        res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Confirmed</title>')
        return
      }
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<title>Checkout</title><form method="POST" action="/checkout" onsubmit="event.preventDefault();setTimeout(()=>this.submit(),300)"><button id="add">Add</button></form>',
        )
    })
    try {
      await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('fixture unavailable')
      const baseUrl = 'http://127.0.0.1:' + address.port + '/'
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_REVIEW', '1')
      vi.stubEnv('APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS', '1')
      vi.stubEnv('APPRAISE_NATIVE_WINDOWS_QUALIFICATION', '1')
      await ensureBuiltInStepDefinitionReadiness(client)
      const project = await createTargetProjectFixture(client, {
        id: randomUUID(),
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'win:' + randomUUID(),
        fingerprint: 'win:' + randomUUID(),
        displayName: 'Windows native checkout',
        automationFramework: engine === 'playwright' ? 'PLAYWRIGHT' : 'SELENIUM',
      })
      const environment = await client.environment.create({
        data: { targetProjectId: project.id, name: 'owned', baseUrl },
      })
      const testModule = await client.module.create({ data: { targetProjectId: project.id, name: 'Checkout' } })
      const suite = await client.testSuite.create({
        data: { targetProjectId: project.id, moduleId: testModule.id, name: 'Checkout' },
      })
      const locator = await client.locator.create({ data: { targetProjectId: project.id, name: 'Add', value: '#add' } })
      const invoke = (id: string, inputs: Record<string, string>) => {
        const d = builtInStepDefinitions.find(d => d.identity.id === id)!
        return { step: { id, version: d.identity.version, definitionHash: computeStepReferenceHash(d) }, inputs }
      }
      const saved = await client.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Checkout mutation',
            description: 'Owned',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                label: 'Open',
                gherkinStep: 'Given checkout opens',
                icon: 'NAVIGATION',
                parameters: [],
                invocation: invoke('browser.navigation.goto', { url: '/' }),
              },
              {
                order: 2,
                label: 'Click',
                gherkinStep: 'When Add clicked',
                icon: 'MOUSE',
                parameters: [],
                invocation: invoke('browser.mouse.click', { target: locator.id }),
              },
              {
                order: 3,
                label: 'Check',
                gherkinStep: 'Then title Confirmed',
                icon: 'VALIDATION',
                parameters: [],
                invocation: invoke('browser.browser.assertion.assert.page.title', { expected: 'Confirmed' }),
              },
            ],
          },
          project.id,
          'person',
        ),
      )
      await client.testSuite.update({ where: { id: suite.id }, data: { testCases: { connect: { id: saved.id } } } })
      const caseRow = await client.testCase.findUniqueOrThrow({ where: { id: saved.id } })
      const prepared = await client.$transaction(tx =>
        prepareSavedNativeScenarioInTransaction(tx, {
          projectId: project.id,
          caseId: saved.id,
          expectedUpdatedAt: caseRow.updatedAt,
        }),
      )
      const seal = (scopeVersion: number) =>
        makeIndependentNativeTargetReview({
          version: 1,
          projectId: project.id,
          environmentId: environment.id,
          scopeVersion,
          baseUrl,
          engine: engine as 'playwright' | 'selenium',
          artifactHash: prepared.artifactHash,
          allowDataChanges: true,
        }).hash
      const request = (hash: string, approve: boolean) => ({
        client,
        projectId: project.id,
        caseId: saved.id,
        expectedUpdatedAt: caseRow.updatedAt,
        artifactHash: prepared.artifactHash,
        requestId: randomUUID(),
        managedRoot: path.join(dir, 'runs'),
        createQualificationTestRun: true,
        runSelection: {
          name: 'Windows native ' + randomUUID(),
          environmentId: environment.id,
          membership: [{ testCaseId: saved.id, testSuiteId: suite.id }],
          tagIds: [],
        },
        independentTargetHash: hash,
        approveDataChanges: approve,
      })
      await expect(runSavedNativeQualification(request(seal(environment.scopeVersion), false))).rejects.toThrow(
        /approval/i,
      )
      await client.environment.update({ where: { id: environment.id }, data: { scopeVersion: { increment: 1 } } })
      await expect(runSavedNativeQualification(request(seal(environment.scopeVersion), true))).rejects.toThrow(
        /changed/i,
      )
      expect(await client.testRun.count({ where: { targetProjectId: project.id } })).toBe(0)
      expect(writes).toBe(0)
      const current = seal(environment.scopeVersion + 1)
      const result = await runSavedNativeQualification(request(current, true))
      expect(writes).toBe(1)
      expect(result.result.cases[0].status).toBe('passed')
      const receipt = await client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: result.id } })
      expect(receipt.policyScope).toBe('portable-independent-reviewed-target-v1')
      expect(receipt.targetReviewHash).toBe(current)
      expect(JSON.parse(receipt.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
      expect(await summarizeRunEvidence(result.testRunRunId!, client)).toMatchObject({ grade: 'valid' })
      hold = true
      const second = request(current, true)
      const running = runSavedNativeQualification(second)
      const cancelled = expect(running).rejects.toThrow(/cancelled/i)
      const deadline = Date.now() + 120000
      while (!hit && Date.now() < deadline) await new Promise(r => setTimeout(r, 50))
      expect(hit).toBe(true)
      const owned = await client.engineNativeQualificationReceipt.findUniqueOrThrow({
        where: { targetProjectId_requestId: { targetProjectId: project.id, requestId: second.requestId } },
      })
      expect(await requestNativeFixtureRunCancellation(client, owned.testRunId!)).toBe(true)
      await cancelled
      expect(writes).toBe(1)
      const closed = await client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: owned.id } })
      expect(JSON.parse(closed.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
    } finally {
      vi.unstubAllEnvs()
      server.closeAllConnections()
      if (server.listening) await new Promise<void>(r => server.close(() => r()))
      await client.$disconnect()
      await rm(dir, { recursive: true, force: true })
    }
  },
  360000,
)
