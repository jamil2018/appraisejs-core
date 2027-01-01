import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { parseSeleniumNativeResult } from './selenium-result'
const exec = promisify(execFile)
const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const expected = 'Free "shipping"'
const nativeText = 'selenium-text=' + JSON.stringify(expected)
const input = 'css=:is(header,[role=banner]) input[data-field="query"]'
const structural = 'css=html:nth-of-type(1) > body:nth-of-type(1) > main:nth-of-type(1) > button:nth-of-type(1)'
const step = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean> = {}) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action,
})
const steps = [
  step('open', 'browser.navigation.navigate.to.environment.base.url'),
  step('fill', 'browser.forms.fill', { target: input, value: 'Checkout' }),
  step('input-value', 'browser.assertions.value', { target: input, value: 'Checkout' }),
  step('click', 'browser.mouse.click', { target: structural }),
  step('clicked', 'browser.assertions.text', { target: '#clicked', text: 'Clicked' }),
  step('count', 'browser.element.property.assertion.assert.element.count', { elementName: nativeText, expected: 1 }),
  step('visible', 'browser.assertions.visible', { target: nativeText }),
  step('exact', 'browser.text.assertion.assert.element.equals.text', {
    elementName: nativeText,
    shouldEqual: true,
    elementText: expected,
  }),
]
type Variant = 'good' | 'wrong' | 'duplicate' | 'hidden' | 'aria-only' | 'too-large'
function fixture(variant: Variant) {
  const text =
    variant === 'wrong'
      ? 'Free <strong>&quot;shipping&quot;</strong> today'
      : 'Free <strong>&quot;shipping&quot;</strong>'
  const result =
    variant === 'aria-only'
      ? '<h2 aria-label="Free &quot;shipping&quot;">Different</h2>'
      : '<h2 ' + (variant === 'hidden' ? 'hidden' : '') + '>' + text + '</h2>'
  const duplicate = variant === 'duplicate' ? '<p>Free &quot;shipping&quot;</p>' : ''
  return (
    '<!doctype html><title>Native locator fixture</title><header role="banner"><input data-field="query"></header><main><button onclick="document.getElementById(\'clicked\').textContent=\'Clicked\'; document.getElementById(\'result\').hidden=false">Open</button><div id="clicked">Before</div><section id="result" hidden><div>' +
    result +
    duplicate +
    '</div></section><p hidden>Free &quot;shipping&quot;</p>' +
    (variant === 'too-large' ? '<i></i>'.repeat(513) : '') +
    '</main>'
  )
}
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)(
  'runs actual structural CSS and exact smallest rendered-text native locators against nested, wrong, duplicate, hidden and oversized fixtures',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-locators-'))
    let variant: Variant = 'good'
    const server = createServer((_, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end(fixture(variant))
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Fixture unavailable')
      const artifact = prepareSeleniumArtifact({
        changesData: true,
        cases: [
          { caseId: 'native-locators', scenarioRevisionId: 'reviewed', title: 'Native reviewed locators', steps },
        ],
      })
      const expectedCases = [{ caseId: 'native-locators', stepIds: steps.map(s => s.stepId) }]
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
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_ALLOW_CHANGES: 'true',
            },
            timeout: 60000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        const parse = (r: { code: number; stdout: string }) =>
          parseSeleniumNativeResult({ reportText: r.stdout, exitCode: r.code, expectedCases }).cases[0]!
        for (const current of ['good', 'wrong', 'duplicate', 'hidden', 'aria-only', 'too-large'] as const) {
          variant = current
          const result = await run()
          expect(result.code, current + ' ' + result.stdout + '\n' + result.stderr).toBe(current === 'good' ? 0 : 1)
          const parsed = parse(result)
          if (current === 'good') expect(parsed.steps.map(s => s.status)).toEqual(steps.map(() => 'passed'))
          else {
            const status = current === 'too-large' ? 'error' : 'failed'
            expect(parsed.status).toBe(status)
            expect(parsed.steps.map(s => s.status)).toEqual([
              'passed',
              'passed',
              'passed',
              'passed',
              'passed',
              status,
              'skipped',
              'skipped',
            ])
            if (current === 'too-large') expect(parsed.steps[5].error).toContain('candidate bound exceeded')
            else if (current === 'duplicate') expect(parsed.steps[5].error).toMatch(/2/)
            else expect(parsed.steps[5].error).toMatch(/0/)
          }
        }
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
