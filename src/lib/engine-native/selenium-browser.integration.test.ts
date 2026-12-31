import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { parseSeleniumNativeResult } from './selenium-result'

const exec = promisify(execFile)
const action = { id: 'a', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const hash = (source: Buffer | string) => createHash('sha256').update(source).digest('hex')
const browserReady = !!process.env.CHROME_BIN && !!process.env.CHROMEDRIVER_PATH

// Actual WebDriver execution, never a mock browser. Requires an explicitly installed matching driver/browser.
it.skipIf(!browserReady)(
  'runs the same native artifact on good and bad owned fixtures in two copied directories',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-selenium-native-'))
    let shipping = 'Free'
    const server = createServer((_, res) =>
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<!doctype html><h1 id="shipping">' + shipping + '</h1><input id="subtotal" value="50">'),
    )
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No local address')
      const artifact = prepareSeleniumArtifact({
        cases: [
          {
            caseId: 'case-50',
            scenarioRevisionId: 'revision-50',
            title: 'Free shipping',
            steps: [
              {
                stepId: 'open',
                operationId: 'browser.navigation.navigate.to.environment.base.url',
                version: '1',
                inputs: {},
                action,
              },
              {
                stepId: 'check',
                operationId: 'browser.text.assertion.assert.element.equals.text',
                version: '1',
                locatorMode: 'strict',
                inputs: { elementName: '#shipping', shouldEqual: true, elementText: 'Free' },
                action,
              },
              {
                stepId: 'contains',
                operationId: 'browser.assertions.text-contains',
                version: '1',
                locatorMode: 'strict',
                inputs: { elementName: '#shipping', shouldContain: true, elementText: 'Free' },
                action,
              },
              {
                stepId: 'text',
                operationId: 'browser.assertions.text',
                version: '1',
                locatorMode: 'strict',
                inputs: { target: '#shipping', text: 'Free' },
                action,
              },
              {
                stepId: 'value',
                operationId: 'browser.assertions.value',
                version: '1',
                locatorMode: 'strict',
                inputs: { target: '#subtotal', value: '50' },
                action,
              },
            ],
          },
        ],
      })
      const env = { ...process.env, APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port }
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const destination = path.join(cwd, file.path)
          await mkdir(path.dirname(destination), { recursive: true })
          await writeFile(destination, file.source)
        }
        await exec(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
          { cwd, timeout: 120000 },
        )
        const run = (overrides: Record<string, string> = {}) =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: { ...env, ...overrides },
            timeout: 45000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({
              code: 0,
              stdout: String(stdout),
              stderr: String(stderr).slice(-12000),
            }),
            error => ({
              code: error.code,
              stdout: String(error.stdout),
              stderr: String(error.stderr).slice(-12000),
            }),
          )
        shipping = 'Free'
        const good = await run()
        expect(good.code, name + ' good fixture\n' + good.stdout + '\n' + good.stderr).toBe(0)
        const expectedCases = [{ caseId: 'case-50', stepIds: ['open', 'check', 'contains', 'text', 'value'] }]
        const parsed = (runResult: { stdout: string; code: number }) =>
          parseSeleniumNativeResult({ reportText: runResult.stdout, exitCode: runResult.code, expectedCases }).cases[0]
        expect(parsed(good)).toMatchObject({
          caseId: 'case-50',
          status: 'passed',
          steps: expectedCases[0].stepIds.map(stepId => ({ stepId, status: 'passed' })),
        })
        shipping = '$10'
        const failure = await run()
        expect(failure.code, name + ' bad fixture\n' + failure.stdout + '\n' + failure.stderr).toBe(1)
        expect(failure.stdout).toContain('Step check failed')
        expect(failure.stdout).toContain('Free')
        expect(failure.stdout).toContain('$10')
        expect(parsed(failure)).toMatchObject({
          caseId: 'case-50',
          status: 'failed',
          steps: [
            { stepId: 'open', status: 'passed' },
            { stepId: 'check', status: 'failed' },
            { stepId: 'contains', status: 'skipped' },
            { stepId: 'text', status: 'skipped' },
            { stepId: 'value', status: 'skipped' },
          ],
        })
        const unavailable = await run({ CHROME_BIN: path.join(cwd, 'no-such-browser') })
        expect(unavailable.code, unavailable.stdout).toBe(1)
        expect(parsed(unavailable)).toMatchObject({
          status: 'error',
          steps: expectedCases[0].stepIds.map(stepId => ({ stepId, status: 'skipped' })),
        })
        for (const file of artifact.files)
          expect(hash(await readFile(path.join(cwd, file.path)))).toBe(hash(file.source))
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
