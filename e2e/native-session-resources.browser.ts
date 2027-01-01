import { verifyProtectedNativeCiExport } from './helpers/native-protected-ci-proof'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'
import { nativeSessionFixture } from '../src/test/native-session-fixture'
import { nativeSessionTestPlan, nativeSessionFlowTestPlan } from '../src/lib/engine-native/native-session-test-plans'
import type { EngineNativePlan } from '../src/lib/engine-native/artifact'
import type { FlowNode } from '../src/lib/engine-native/native-scenario-flow'
import { isNativeSessionOperation } from '../src/lib/engine-native/native-session-contract'
import { type NativeSessionConfiguration } from '../src/lib/engine-native/native-session-authoring'

const selected = process.env.APPRAISE_NATIVE_SESSION_ENGINE?.toUpperCase()
const composed = process.env.APPRAISE_NATIVE_SESSION_FLOW_PROOF === '1'
const engines = (selected === 'PLAYWRIGHT' || selected === 'SELENIUM' ? [selected] : ['PLAYWRIGHT', 'SELENIUM']) as (
  'PLAYWRIGHT' | 'SELENIUM'
)[]
for (const engine of engines)
  test(
    'author explicit ' +
      engine +
      (composed ? ' session and typed flow resources' : ' session resources') +
      ', approve named identities, run and reopen retained report',
    async ({ page, context, baseURL }) => {
      test.setTimeout(420000)
      if (
        !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
        process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
      )
        throw Error('Require disposable test database.')
      const targetProjectId = randomUUID()
      const owned = nativeSessionFixture()
      try {
        await new Promise<void>(resolve => owned.server.listen(0, '127.0.0.1', resolve))
        const address = owned.server.address()
        if (!address || typeof address === 'string') throw Error('Fixture unavailable')
        const target = 'http://127.0.0.1:' + address.port + '/'
        await ensureBuiltInStepDefinitionReadiness(prisma)
        await createTargetProjectFixture(prisma, {
          id: targetProjectId,
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'native-session-ui:' + targetProjectId,
          fingerprint: targetProjectId,
          displayName: 'Native ' + engine + ' session UI',
          automationFramework: engine,
        })
        await prisma.environment.create({ data: { targetProjectId, name: 'Owned session fixture', baseUrl: target } })
        const testModule = await prisma.module.create({ data: { targetProjectId, name: 'Session module' } })
        const suite = await prisma.testSuite.create({
          data: { targetProjectId, moduleId: testModule.id, name: 'Native identity suite' },
        })
        const role = await prisma.locator.create({ data: { targetProjectId, name: 'Role status', value: '#role' } })
        const plan: EngineNativePlan = composed ? nativeSessionFlowTestPlan() : nativeSessionTestPlan()
        await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
        for (const planned of plan.cases) {
          const stock = planned.steps.filter(s => !isNativeSessionOperation(s.operationId))
          const authored = await prisma.$transaction(tx =>
            createTestCaseFromInputInTransaction(
              tx,
              {
                title: planned.title,
                description: 'Owned synthetic fixture',
                testSuiteIds: [],
                steps: stock.map((s, index) => {
                  const definition = builtInStepDefinitions.find(d => d.identity.id === s.operationId)!
                  const inputs = { ...s.inputs, ...(s.inputs.target === '#role' ? { target: role.id } : {}) }
                  return {
                    order: index + 1,
                    label: s.stepId,
                    gherkinStep: 'Native ' + s.stepId,
                    icon:
                      s.operationId === 'browser.navigation.goto' ? ('NAVIGATION' as const) : ('VALIDATION' as const),
                    parameters: [],
                    invocation: {
                      step: {
                        id: definition.identity.id,
                        version: definition.identity.version,
                        definitionHash: computeStepReferenceHash(definition),
                      },
                      inputs,
                    },
                  }
                }),
              },
              targetProjectId,
              'person',
            ),
          )
          await prisma.testSuite.update({
            where: { id: suite.id },
            data: { testCases: { connect: { id: authored.id } } },
          })
          const actual = await prisma.testCaseStep.findMany({
            where: { testCaseId: authored.id },
            orderBy: { order: 'asc' },
          })
          const events: NativeSessionConfiguration['events'] = []
          let precedingStock = 0
          for (const step of planned.steps) {
            if (isNativeSessionOperation(step.operationId)) {
              events.push({
                id: step.stepId,
                operation: step.operationId.slice(
                  'browser.session.'.length,
                ) as NativeSessionConfiguration['events'][number]['operation'],
                session: String(step.inputs.session),
                beforeStepId: actual[precedingStock]?.id ?? null,
              })
            } else precedingStock++
          }
          const configuration = { version: 1 as const, resources: planned.sessions, events }
          await page.goto('/test-cases/' + authored.id + '?project=' + targetProjectId)
          await page.getByLabel('Reviewed session resource and event configuration').fill(JSON.stringify(configuration))
          await page.getByRole('button', { name: 'Save native session resources', exact: true }).click()
          await expect
            .poll(
              async () =>
                !!(await prisma.testCase.findUnique({ where: { id: authored.id } }))?.nativeSessionResourceJson,
              { timeout: 30000 },
            )
            .toBe(true)
          if (planned.flow) {
            const templates = new Map(stock.map((step, i) => [step.stepId, actual[i].id]))
            for (const event of events) templates.set(event.id, 'session:' + event.id)
            const remap = (node: FlowNode): FlowNode => {
              if (node.kind === 'action') {
                const stepId = templates.get(node.stepId)
                if (!stepId) throw Error('Missing exact saved Action template')
                return { ...node, stepId }
              }
              if (node.kind === 'if') return { ...node, then: node.then.map(remap), else: node.else.map(remap) }
              return { ...node, children: node.children.map(remap) }
            }
            const flow = {
              ...planned.flow,
              setup: planned.flow.setup.map(remap),
              body: planned.flow.body.map(remap),
              teardown: planned.flow.teardown.map(remap),
            }
            await page.goto('/test-cases/' + authored.id + '?project=' + targetProjectId)
            const editor = page.getByLabel('Native flow JSON', { exact: true })
            await expect(editor).toBeEnabled()
            await editor.fill(JSON.stringify(flow))
            await page.getByRole('button', { name: 'Save executable flow', exact: true }).click()
            await expect
              .poll(async () => !!(await prisma.testCase.findUnique({ where: { id: authored.id } }))?.nativeFlowJson, {
                timeout: 30000,
              })
              .toBe(true)
          }
        }
        await page.goto('/test-runs/create?project=' + targetProjectId)
        await page.getByLabel('Name', { exact: true }).fill('Native reviewed identity run')
        await page.getByRole('radio', { name: 'By Test Suites' }).click()
        await page.getByRole('button', { name: 'Select test suite(s)' }).click()
        const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
        const box = dialog.getByRole('checkbox', { name: 'Select suite Native identity suite', exact: true })
        await expect(() => box.check({ timeout: 2000 })).toPass({ timeout: 15000 })
        await dialog.getByRole('button', { name: 'Save', exact: true }).click()
        await page.getByLabel('Environment', { exact: true }).click()
        await page.getByRole('option', { name: 'Owned session fixture', exact: true }).click()
        const review = page.getByRole('button', { name: 'Review native source', exact: true })
        await expect(review).toBeEnabled({ timeout: 30000 })
        await review.click()
        const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
        await expect(start).toBeVisible()
        await expect(start).toBeDisabled()
        await page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ }).check()
        await expect(start).toBeDisabled()
        expect(owned.hits.loginPosts).toBe(0)
        expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
        for (const identity of owned.values) {
          await page.getByLabel(identity.ref + ' username', { exact: true }).fill(identity.username)
          await page.getByLabel(identity.ref + ' password', { exact: true }).fill(identity.password)
        }
        await page.getByRole('button', { name: 'Approve identities for this exact run' }).click()
        await expect(start).toBeEnabled()
        const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
        expect(retained.engine).toBe(engine.toLowerCase())
        for (const identity of owned.values) {
          expect(retained.artifactJson).not.toContain(identity.username)
          expect(retained.artifactJson).not.toContain(identity.password)
        }
        await start.click()
        await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
        await expect
          .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId } }))?.status, {
            timeout: 180000,
          })
          .toBe('COMPLETED')
        const run = await prisma.testRun.findFirstOrThrow({
          where: { targetProjectId },
          include: { reports: true, engineNativeQualification: true },
        })
        expect(
          run.result,
          JSON.stringify({
            receiptStatus: run.engineNativeQualification?.status,
            error: run.engineNativeQualification?.errorMessage,
            hits: owned.hits,
          }),
        ).toBe('PASSED')
        const receipt = run.engineNativeQualification!
        expect(receipt.artifactHash).toBe(retained.artifactHash)
        expect(receipt.sessionIdentityApprovalHash).toMatch(/^sha256:[a-f0-9]{64}$/)
        expect(JSON.parse(receipt.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        expect(owned.hits).toMatchObject({ loginPosts: 2, anonymous: 1, rejected: 0 })
        expect(run.reports).toHaveLength(1)
        for (const identity of owned.values) {
          expect(JSON.stringify(receipt)).not.toContain(identity.username)
          expect(JSON.stringify(receipt)).not.toContain(identity.password)
        }
        await page.reload()
        await expect(page.getByText('Native reviewed identity run', { exact: true })).toBeVisible()
        await verifyProtectedNativeCiExport({
          page,
          artifactHash: receipt.artifactHash,
          artifactJson: retained.artifactJson,
          engine: engine.toLowerCase() as 'playwright' | 'selenium',
          target,
          privateValues: owned.values.flatMap(v => [v.username, v.password]),
          resolveAlias: alias => {
            for (const value of owned.values) {
              if (alias.endsWith('_' + value.ref + '_USERNAME')) return value.username
              if (alias.endsWith('_' + value.ref + '_PASSWORD')) return value.password
            }
            return undefined
          },
        })
        await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId)
        await expect(page.getByText(plan.cases[0].title, { exact: true })).toBeVisible()
        await expect(page.getByText(plan.cases[1].title, { exact: true })).toBeVisible()
        await page.reload()
        await expect(page.getByText(plan.cases[0].title, { exact: true })).toBeVisible()
        expect(
          await prisma.reportStep.count({
            where: {
              name: 'browser.session.authenticate',
              status: 'PASSED',
              reportScenario: { reportFeature: { reportId: run.reports[0].id } },
            },
          }),
        ).toBe(4)
        if (composed) {
          expect(
            await prisma.reportStep.count({
              where: {
                status: 'SKIPPED',
                nativeFlowSkipReason: 'branch',
                reportScenario: { reportFeature: { reportId: run.reports[0].id } },
              },
            }),
          ).toBe(2)
          expect(
            await prisma.reportStep.count({
              where: {
                name: 'browser.session.close',
                status: 'PASSED',
                reportScenario: { reportFeature: { reportId: run.reports[0].id } },
              },
            }),
          ).toBe(3)
        }
      } finally {
        owned.server.closeAllConnections()
        if (owned.server.listening) await new Promise<void>(resolve => owned.server.close(() => resolve()))
      }
    },
  )
