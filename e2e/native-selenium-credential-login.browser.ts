import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'

test('review native credential login then grant/refuse one exact owned POST and reopen exact evidence', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(600000)
  const password = process.env.APPRAISE_SE_OWNED_FIXTURE_PASSWORD
  if (
    !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
    process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
    !password?.startsWith('SYNTHETIC-')
  )
    throw Error('Owned disposable credential login fixture required.')
  const username = 'SYNTHETIC-USER-' + randomUUID()
  let unsafeHeaders = 0
  let mode: 'correct' | 'wrong' | 'refused' | 'cancelled' | 'redirect303' | 'redirect307' | 'repeat' = 'correct'
  let submissions = 0,
    successorHits = 0,
    validValues = 0
  const site = createServer((request, response) => {
    if (request.url === '/after') {
      successorHits++
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1 id="status">Signed in</h1>')
      return
    }
    if (request.method === 'POST' && request.url === '/login') {
      submissions++
      let body = ''
      request.on('data', chunk => {
        body += String(chunk)
        if (body.length > 4096) request.destroy()
      })
      request.on('end', () => {
        const exact = body === JSON.stringify({ username, password })
        if (exact) validValues++
        const acceptedHeaders = new Set(['host', 'origin', 'content-type', 'content-length', 'accept', 'connection'])
        if (
          !Object.keys(request.headers).every(key => acceptedHeaders.has(key)) ||
          request.headers.origin !== 'http://127.0.0.1:43217' ||
          request.headers['content-type'] !== 'application/json' ||
          request.headers.accept !== 'application/json' ||
          Object.values(request.headers).some(
            value => String(value).includes(password) || String(value).includes(username),
          )
        )
          unsafeHeaders++
        const matches = exact && mode !== 'wrong'
        if (mode === 'redirect303' || mode === 'redirect307') {
          response.writeHead(mode === 'redirect303' ? 303 : 307, { Location: '/after' }).end()
          return
        }
        response.writeHead(200, { 'Content-Type': 'text/plain' }).end(matches ? 'Signed in' : 'Invalid credentials')
      })
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(
      `<!doctype html><h1 id="status">Please sign in</h1><input autocomplete="username" id="username"><input type="password" id="field"><button id="submit">Sign in</button><script>
const mode=${JSON.stringify(mode)},u=document.querySelector('#username'),p=document.querySelector('#field'),status=document.querySelector('#status');
document.querySelector('#submit').onclick=async()=>{
  const send=()=>fetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u.value,password:p.value})});
  try{const result=await send();const text=await result.text();if(mode==='repeat')await send().catch(()=>{});status.textContent=text}catch{}
};
</script>`,
    )
  })
  try {
    await new Promise<void>(resolve => site.listen(43217, '127.0.0.1', resolve))
    await ensureBuiltInStepDefinitionReadiness(prisma)
    const targetProjectId = randomUUID()
    await createTargetProjectFixture(prisma, {
      id: targetProjectId,
      kind: 'REMOTE_BLACK_BOX',
      canonicalIdentity: 'owned-login:' + targetProjectId,
      fingerprint: 'owned-login:' + targetProjectId,
      displayName: 'Owned Selenium login fixture',
      automationFramework: 'SELENIUM',
    })
    const environment = await prisma.environment.create({
      data: {
        targetProjectId,
        name: 'Owned credential fixture',
        baseUrl: 'http://127.0.0.1:43217',
        credentialState: 'REFERENCE_CONFIGURED',
        username,
        passwordEnvironmentVariable: 'APPRAISE_SE_OWNED_FIXTURE_PASSWORD',
      },
    })
    const testModule = await prisma.module.create({ data: { targetProjectId, name: 'Checkout' } })
    const suite = await prisma.testSuite.create({
      data: { targetProjectId, moduleId: testModule.id, name: 'Owned login suite' },
    })
    const usernameField = await prisma.locator.create({
      data: { targetProjectId, name: 'Configured username', value: '#username' },
    })
    const field = await prisma.locator.create({ data: { targetProjectId, name: 'Configured field', value: '#field' } })
    const submit = await prisma.locator.create({ data: { targetProjectId, name: 'Login submit', value: '#submit' } })
    const status = await prisma.locator.create({ data: { targetProjectId, name: 'Login status', value: '#status' } })
    const invoke = (id: string, inputs: Record<string, string | boolean>) => {
      const definition = builtInStepDefinitions.find(d => d.identity.id === id)!
      return {
        step: { id, version: definition.identity.version, definitionHash: computeStepReferenceHash(definition) },
        inputs,
      }
    }
    const authored = await prisma.$transaction(tx =>
      createTestCaseFromInputInTransaction(
        tx,
        {
          title: 'Owned login proof',
          description: 'Disposable fixture only',
          testSuiteIds: [],
          steps: [
            {
              order: 1,
              label: 'Open login',
              gherkinStep: 'Given the login page is open',
              icon: 'NAVIGATION',
              parameters: [],
              invocation: invoke('browser.navigation.goto', { url: '/' }),
            },
            {
              order: 2,
              label: 'Fill configured username',
              gherkinStep: 'When configured username is filled',
              icon: 'INPUT',
              parameters: [],
              invocation: invoke('browser.forms.fill.configured.credential', { target: usernameField.id }),
            },
            {
              order: 3,
              label: 'Fill configured field',
              gherkinStep: 'When configured field is filled',
              icon: 'INPUT',
              parameters: [],
              invocation: invoke('browser.forms.fill.configured.credential', { target: field.id }),
            },
            {
              order: 4,
              label: 'Submit login',
              gherkinStep: 'When the user submits sign in',
              icon: 'MOUSE',
              parameters: [],
              invocation: invoke('browser.mouse.click', { target: submit.id }),
            },
            {
              order: 5,
              label: 'Check login outcome',
              gherkinStep: 'Then status is Signed in',
              icon: 'VALIDATION',
              parameters: [],
              invocation: invoke('browser.text.assertion.assert.element.equals.text', {
                elementName: status.id,
                shouldEqual: true,
                elementText: 'Signed in',
              }),
            },
          ],
        },
        targetProjectId,
        'person',
      ),
    )
    await prisma.testSuite.update({ where: { id: suite.id }, data: { testCases: { connect: { id: authored.id } } } })
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    let artifactHash: string | undefined
    const scenarios = ['correct', 'wrong', 'refused', 'cancelled', 'redirect303', 'redirect307', 'repeat'] as const
    for (const selected of scenarios) {
      mode = selected
      const before = submissions,
        validBefore = validValues
      await page.goto('/test-runs/create?project=' + targetProjectId)
      await page.getByLabel('Name', { exact: true }).fill('Owned login ' + mode)
      await page.getByRole('radio', { name: 'By Test Suites' }).click()
      await page.getByRole('button', { name: 'Select test suite(s)' }).click()
      const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
      await expect(() =>
        dialog.getByRole('checkbox', { name: 'Select suite Owned login suite', exact: true }).check({ timeout: 2000 }),
      ).toPass({ timeout: 15000 })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByLabel('Environment', { exact: true }).click()
      await page.getByRole('option', { name: 'Owned credential fixture', exact: true }).click()
      await page.getByRole('button', { name: 'Review native source', exact: true }).click()
      const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
      await expect(start).toBeVisible({ timeout: 60000 })
      await expect(page.getByText(/Managed credential login preview: one reviewed POST \/login/)).toBeVisible()
      const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
      artifactHash ??= retained.artifactHash
      expect(retained.artifactHash).toBe(artifactHash)
      expect(retained.artifactJson.includes(password) || retained.artifactJson.includes(username)).toBe(false)
      expect(
        JSON.parse(retained.artifactJson).files.some((f: { source: string }) =>
          f.source.includes('credentialSubmissionPath:"/login"'),
        ),
      ).toBe(true)
      expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId } })).toBe(1)
      await expect(page.getByText(/Reviewed credential environment:/)).toBeVisible()
      if (selected === 'correct') {
        await prisma.environment.update({ where: { id: environment.id }, data: { scopeVersion: { increment: 1 } } })
        await start.click()
        await expect(page.getByRole('button', { name: 'Review native source', exact: true })).toBeVisible({
          timeout: 60000,
        })
        expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
        expect(submissions).toBe(before)
        await page.getByRole('button', { name: 'Review native source', exact: true }).click()
        await expect(start).toBeVisible({ timeout: 60000 })
        expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId } })).toBe(1)
      }
      await start.click()
      await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
      const permission = page.getByRole('group', { name: /Allow this test to change data on 127\.0\.0\.1/ })
      await expect(permission).toBeVisible({ timeout: 60000 })
      await expect(permission.getByText('POST /login', { exact: true })).toBeVisible()
      await expect(permission.getByText('Configured credential (not displayed)', { exact: true })).toBeVisible()
      expect((await permission.innerText()).includes(password)).toBe(false)
      expect(submissions).toBe(before)
      const waiting = await prisma.testRun.findFirstOrThrow({
        where: { targetProjectId, name: 'Owned login ' + mode },
        include: { engineNativeQualification: true },
      })
      const pending = await prisma.engineNativeRunPermission.findMany({
        where: { qualificationReceiptId: waiting.engineNativeQualification!.id },
      })
      expect(pending).toHaveLength(1)
      expect(pending[0]).toMatchObject({ status: 'WAITING', method: 'POST', path: '/login' })
      expect(JSON.stringify(pending).includes(password)).toBe(false)
      expect(
        await prisma.engineNativeCredentialIssue.count({
          where: { qualificationReceiptId: waiting.engineNativeQualification!.id },
        }),
      ).toBe(1)
      if (mode === 'cancelled') await page.getByRole('button', { name: 'Cancel Run', exact: true }).click()
      else
        await permission
          .getByRole('button', { name: mode === 'refused' ? 'Don’t allow' : 'Allow once', exact: true })
          .click()
      const expected =
        mode === 'correct' ? 'PASSED' : mode === 'wrong' ? 'FAILED' : mode === 'cancelled' ? 'CANCELLED' : 'BLOCKED'
      await expect
        .poll(async () => (await prisma.testRun.findUnique({ where: { id: waiting.id } }))?.result, { timeout: 90000 })
        .toBe(expected)
      const run = await prisma.testRun.findUniqueOrThrow({
        where: { id: waiting.id },
        include: { reports: true, engineNativeQualification: true },
      })
      const proof = run.engineNativeQualification!
      expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
      expect(proof).toMatchObject({
        engine: 'selenium',
        artifactHash,
        environmentId: environment.id,
        policyScope: 'http-loopback-credential-auth-v1',
      })
      const records = await prisma.engineNativeRunPermission.findMany({ where: { qualificationReceiptId: proof.id } })
      expect(records).toHaveLength(1)
      expect(
        JSON.stringify({ run, records }).includes(password) || JSON.stringify({ run, records }).includes(username),
      ).toBe(false)
      expect(successorHits).toBe(0)
      expect(unsafeHeaders).toBe(0)
      const sent = mode !== 'refused' && mode !== 'cancelled'
      expect(submissions - before).toBe(sent ? 1 : 0)
      expect(validValues - validBefore).toBe(sent ? 1 : 0)
      if (mode === 'correct' || mode === 'wrong') {
        expect(records[0]).toMatchObject({ status: 'ALLOWED', decisionSource: 'UI' })
        expect(proof.credentialIssueHash).toMatch(/^sha256:/)
        expect(proof.reportText?.includes(records[0].requestId)).toBe(true)
        expect(run.reports).toHaveLength(1)
        await page.reload()
        await expect(
          page.getByText('Verified credential issue and native execution evidence.', { exact: true }),
        ).toBeVisible({ timeout: 60000 })
        const raw = await page.request.get(
          '/api/test-runs/' + run.runId + '/download?targetProjectId=' + targetProjectId,
        )
        expect(raw.ok()).toBe(true)
        expect((await raw.body()).includes(Buffer.from(password))).toBe(false)
        const directory = await mkdtemp(join(tmpdir(), 'owned-native-login-source-'))
        try {
          const archive = join(directory, 'receipt.zip')
          await writeFile(archive, await raw.body())
          const report = execFileSync('unzip', ['-p', archive, 'selenium-native-report.json'])
          expect(report.toString()).toBe(proof.reportText)
          expect(report.includes(Buffer.from(password)) || report.includes(Buffer.from(username))).toBe(false)
          const href = await page
            .getByRole('region', { name: 'Native source' })
            .getByRole('link', { name: 'Download exact native source' })
            .getAttribute('href')
          expect(href).toBeTruthy()
          const source = await page.request.get(href!)
          expect(source.ok()).toBe(true)
          await writeFile(archive, await source.body())
          for (const file of JSON.parse(retained.artifactJson).files) {
            const bytes = execFileSync('unzip', ['-p', archive, file.path])
            expect(bytes.equals(Buffer.from(file.source))).toBe(true)
            expect(bytes.includes(Buffer.from(password)) || bytes.includes(Buffer.from(username))).toBe(false)
          }
        } finally {
          await rm(directory, { recursive: true, force: true })
        }
        if (mode === 'correct') {
          const existingHash = records[0].decisionHash
          await prisma.engineNativeRunPermission.update({
            where: { requestId: records[0].requestId },
            data: { decisionHash: 'sha256:' + '0'.repeat(64) },
          })
          const changed = await page.request.get(
            '/api/test-runs/' + run.runId + '/download?targetProjectId=' + targetProjectId,
          )
          expect(changed.ok()).toBe(false)
          await prisma.engineNativeRunPermission.update({
            where: { requestId: records[0].requestId },
            data: { decisionHash: existingHash },
          })
          const restored = await page.request.get(
            '/api/test-runs/' + run.runId + '/download?targetProjectId=' + targetProjectId,
          )
          expect(restored.ok()).toBe(true)
        }

        await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId)
        await expect(page.getByText('Owned login proof', { exact: true }).first()).toBeVisible()
        expect(
          (await page.locator('body').innerText()).includes(password) ||
            (await page.locator('body').innerText()).includes(username),
        ).toBe(false)
      } else {
        expect(run.reports).toHaveLength(0)
        if (mode === 'refused') expect(records[0]).toMatchObject({ status: 'REFUSED', decisionSource: 'UI' })
        if (mode === 'cancelled')
          expect(JSON.parse(proof.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
      }
    }
  } finally {
    site.closeAllConnections()
    if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
  }
})
