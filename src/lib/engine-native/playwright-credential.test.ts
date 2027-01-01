import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { parsePlaywrightNativeResult } from './playwright-result'
import { credentialOperationId } from './playwright-credential'
const exec = promisify(execFile)
const password = 'Synthetic-PW-61baf9f3c4!'
const wrongPassword = 'Synthetic-Wrong-PW-b83a143!'
const username = 'synthetic_user_8ce994'
type Action = [string, PlaywrightArtifactStep['inputs']]
const open: Action = ['browser.navigation.goto', { url: '/' }]
const fillUser: Action = [credentialOperationId, { target: '#username' }]
const fillPassword: Action = [credentialOperationId, { target: '#password' }]
const verify: Action = [
  'browser.text.assertion.assert.element.equals.text',
  { elementName: '#status', elementText: 'accepted', shouldEqual: true },
]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Native credential-protected run',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
function noSecrets(text: string | Buffer, source = 'credential evidence') {
  for (const value of [password, wrongPassword, username])
    expect(Buffer.from(text).includes(Buffer.from(value)), source).toBe(false)
}
it('uses runtime environment credentials, a value-free reporter and explicit standalone restrictions', () => {
  const artifact = preparePlaywrightArtifact({ cases: [scenario('case', [open, fillUser, fillPassword, verify])] })
  for (const f of artifact.files) noSecrets(f.source)
  expect(artifact.files.find(f => f.path === 'actions.cjs')!.source).toContain('process.env.APPRAISE_ENV_PASSWORD')
  expect(artifact.files.find(f => f.path === 'playwright-fixtures.cjs')!.source).toContain(
    "!['APPRAISE_ENV_PASSWORD','APPRAISE_ENV_USERNAME'].includes(name)",
  )
  expect(artifact.files.find(f => f.path === 'playwright.config.cjs')!.source).toContain("'./credential-reporter.cjs'")
  expect(artifact.files.find(f => f.path === 'credential-reporter.cjs')!.source).not.toContain('r.stdout')
  expect(artifact.files.find(f => f.path === 'credential-reporter.cjs')!.source).not.toContain('r.stderr')
  expect(artifact.files.find(f => f.path === 'credential-reporter.cjs')!.source).not.toContain('r.attachments')
  for (const action of [
    ['browser.data.diagnostics.capture.page.screenshot', { variableName: 'screen' }],
    ['browser.downloads.click.and.store.download', { elementName: '#download', variableName: 'item' }],
    ['browser.forms.upload.stored.file', { elementName: '#file', variableName: 'path' }],
    [credentialOperationId, { target: '#password', value: password }],
  ] as Action[])
    expect(() => preparePlaywrightArtifact({ cases: [scenario('bad', [open, fillPassword, action])] })).toThrow()
  expect(
    preparePlaywrightArtifact({ cases: [scenario('ordinary', [open, verify])] }).files.some(
      f => f.path === 'credential-reporter.cjs',
    ),
  ).toBe(false)
})
async function filesBelow(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) files.push(...(await filesBelow(p)))
    else if (e.isFile()) files.push(p)
  }
  return files
}
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical standalone native runtime credential boundary',
  () => {
    it('fills runtime synthetic credentials, preserves native failures and emits no credential value even in assertion and locator diagnostics', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-credential-'))
      let requests = 0
      const server = createServer((req, res) => {
        if (req.url === '/favicon.ico') {
          res.writeHead(204).end()
          return
        }
        requests++
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(`<!doctype html><input id="username" type="text" autocomplete="username" oninput="update()">
      <input id="password" type="password" oninput="update()">
      <p id="status">waiting</p><p id="echo"></p>
      <script>function update(){const u=document.getElementById('username').value,p=document.getElementById('password').value;document.getElementById('echo').textContent=p;document.getElementById('status').textContent=u===${JSON.stringify(username)}&&p===${JSON.stringify(password)}?'accepted':'rejected'}</script>`)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error('Missing local fixture')
        const baseURL = 'http://127.0.0.1:' + addr.port
        const c = scenario('case', [open, fillUser, fillPassword, verify])
        const shared = preparePlaywrightArtifact({ cases: [c] })
        async function run(
          name: string,
          caseData: ReturnType<typeof scenario>,
          runtimePassword: string,
          expected: number,
          extraEnv: Record<string, string> = {},
          extraArgs: string[] = [],
          artifact = preparePlaywrightArtifact({ cases: [caseData] }),
        ) {
          const cwd = path.join(root, name)
          for (const f of artifact.files) {
            noSecrets(f.source)
            const p = path.join(cwd, f.path)
            await mkdir(path.dirname(p), { recursive: true })
            await writeFile(p, f.source)
          }
          const execution = await exec(
            process.execPath,
            [path.resolve('node_modules/@playwright/test/cli.js'), 'test', ...extraArgs],
            {
              cwd,
              timeout: 90000,
              env: {
                ...process.env,
                NODE_PATH: path.resolve('node_modules'),
                APPRAISE_ALLOW_CHANGES: 'true',
                APPRAISE_BASE_URL: baseURL,
                APPRAISE_ENV_PASSWORD: runtimePassword,
                APPRAISE_ENV_USERNAME: username,
                APPRAISE_NATIVE_POLICY: '',
                APPRAISE_NATIVE_LIFECYCLE_SOCKET: '',
                CHROME_BIN: '',
                PLAYWRIGHT_BROWSERS_PATH: '',
                DEBUG: '',
                PWDEBUG: '',
                NODE_DEBUG: '',
                PLAYWRIGHT_DEBUG: '',
                ...extraEnv,
              },
            },
          ).then(
            result => ({ code: 0, ...result }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          // Never put process output containing a potential credential into a test failure.
          noSecrets(execution.stdout || '')
          noSecrets(execution.stderr || '')
          expect(execution.code).toBe(expected)
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
          for (const f of await filesBelow(cwd)) noSecrets(await readFile(f), path.relative(cwd, f))
          if (extraArgs.includes('--reporter=list')) return null
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          noSecrets(reportText)
          const projected = parsePlaywrightNativeResult({
            reportText,
            exitCode: expected,
            expectedCases: [{ caseId: caseData.caseId, stepIds: caseData.steps.map(s => s.stepId) }],
          })
          return projected.cases[0]
        }
        const good = await run('good', c, password, 0, {}, [], shared)
        expect(good?.status).toBe('passed')
        expect(good?.steps.every(s => s.status === 'passed')).toBe(true)
        const wrong = await run('wrong', c, wrongPassword, 1, {}, [], shared)
        expect(wrong?.status).toBe('failed')
        expect(wrong?.steps.at(-1)).toMatchObject({
          status: 'failed',
          error: 'Credential-protected native action or runner error.',
        })
        const leakCase = scenario('assertion', [
          open,
          fillUser,
          fillPassword,
          ['browser.assertions.value', { target: '#password', value: 'not-actual-password' }],
        ])
        const leak = await run('failed-assertion', leakCase, password, 1)
        expect(leak?.status).toBe('failed')
        expect(leak?.steps.at(-1)).toMatchObject({
          status: 'failed',
          error: 'Credential-protected native action or runner error.',
        })
        const missingLocator = scenario('missing-locator', [open, [credentialOperationId, { target: '#missing' }]])
        const locator = await run('failed-locator', missingLocator, password, 1)
        expect(locator?.status).toBe('error')
        expect(locator?.steps.at(-1)).toMatchObject({
          status: 'error',
          error: 'Credential-protected native action or runner error.',
        })
        const before = requests
        const missing = await run('missing', c, '', 1, {}, [], shared)
        expect(missing?.status).toBe('error')
        expect(missing?.steps.every(s => s.status === 'skipped')).toBe(true)
        const managed = await run('managed-refused', c, password, 1, { APPRAISE_NATIVE_POLICY: '1' }, [], shared)
        expect(managed?.status).toBe('error')
        const external = await run(
          'external-browser-refused',
          c,
          password,
          1,
          { CHROME_BIN: '/not-owned/browser' },
          [],
          shared,
        )
        expect(external?.status).toBe('error')
        await run('reporter-override-refused', c, password, 1, {}, ['--reporter=list'], shared)
        expect(requests).toBe(before)
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
