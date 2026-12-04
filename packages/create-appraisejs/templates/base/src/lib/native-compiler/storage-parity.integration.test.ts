import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { compileNativePlan, nativeOperation, type NativePlan } from './compiler'
import { emitStorageStep } from './storage'

const exec = promisify(execFile)
const setLocal = 'browser.browser.state.set.local.storage.value'
const setSession = 'browser.browser.state.set.session.storage.value'
const assertLocal = 'browser.browser.assertion.assert.local.storage.value'
const assertSession = 'browser.browser.assertion.assert.session.storage.value'
const clear = 'browser.browser.state.clear.web.storage'
const key = 'review "雪"\nkey'
const value = 'participant “42” · 雪\n"quoted" \\ end'
const observedOnly = 'synthetic-receipt-observation'

function step(stepId: string, operationId: string, inputs: Record<string, string> = {}): NativePlan['steps'][number] {
  return { stepId, operationId, inputs, version: '1' }
}
const open = step('open', nativeOperation.navigate)
const passing = [
  open,
  step('missing-local', assertLocal, { key, expected: '' }),
  step('missing-session', assertSession, { key, expected: '' }),
  step('empty-local', setLocal, { key, value: '' }),
  step('session-write', setSession, { key, value: 'first' }),
  step('observe-empty', nativeOperation.reload),
  step('empty-is-present', nativeOperation.title, { expected: 'Empty local value is present' }),
  step('session-overwrite', setSession, { key, value }),
  step('local-overwrite', setLocal, { key, value: 'local-final' }),
  step('local-assert', assertLocal, { key, expected: 'local-final' }),
  step('session-assert', assertSession, { key, expected: value }),
  step('observe-writes', nativeOperation.reload),
  step('stored-in-own-namespaces', nativeOperation.title, { expected: 'Both stores match' }),
  step('clear', clear),
  step('cleared-local', assertLocal, { key, expected: '' }),
  step('cleared-session', assertSession, { key, expected: '' }),
  step('observe-clear', nativeOperation.reload),
  step('both-empty', nativeOperation.title, { expected: 'Both stores empty' }),
]
function mismatch(operationId: string) {
  return [
    open,
    step('mismatch', operationId, { key: 'fixture', expected: 'approved replacement' }),
    step('skipped-clear', clear),
  ]
}

it('requires exact literal inputs for each storage operation', () => {
  for (const operation of [setLocal, setSession]) {
    expect(() => emitStorageStep(operation, { key, expected: value }, 'playwright')).toThrow()
    expect(() => emitStorageStep(operation, { key, value: 42 }, 'playwright')).toThrow()
  }
  for (const operation of [assertLocal, assertSession]) {
    expect(() => emitStorageStep(operation, { key, expected: value, value }, 'selenium')).toThrow()
    expect(() => emitStorageStep(operation, { key, expected: false }, 'selenium')).toThrow()
  }
  expect(() => emitStorageStep(clear, { key }, 'playwright')).toThrow()
  expect(() =>
    emitStorageStep('browser.browser.state.set.storage.from.variable', { key, value }, 'playwright'),
  ).toThrow()
})

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('loopback Web Storage runner parity', () => {
  const server = createServer((_req, res) => {
    // Page-owned observations independently verify physical stores, including setItem(key, '') versus removeItem.
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><title>Unmatched state</title><script>
      if (!window.name) {
        window.name = 'review'
        localStorage.setItem('fixture', ${JSON.stringify(observedOnly)})
        sessionStorage.setItem('fixture', ${JSON.stringify(observedOnly)})
      }
      const key = ${JSON.stringify(key)}
      if (localStorage.getItem(key) === '' && sessionStorage.getItem(key) === 'first')
        document.title = 'Empty local value is present'
      if (localStorage.getItem(key) === 'local-final' && sessionStorage.getItem(key) === ${JSON.stringify(value)})
        document.title = 'Both stores match'
      if (!localStorage.length && !sessionStorage.length) document.title = 'Both stores empty'
    </script>`)
  })
  let baseUrl: string
  let directory: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-storage-parity-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Loopback target unavailable')
    baseUrl = `http://127.0.0.1:${address.port}/storage`
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })

  it('observes the canonical legacy handlers in Chromium', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      for (const steps of [passing, mismatch(assertLocal), mismatch(assertSession)]) {
        const page = await browser.newPage()
        try {
          for (const current of steps) {
            const run = executeBrowserOperation(current.operationId + '@1', {
              world: { page },
              inputs: current.inputs,
              baseUrl,
              resolveLocator: () => {
                throw Error('Storage uses no locator')
              },
            })
            if (current.stepId === 'mismatch') {
              await expect(run).rejects.toMatchObject({ code: 'operation_assertion_failed' })
              break
            }
            await run
          }
        } finally {
          await page.close()
        }
      }
    } finally {
      await browser.close()
    }
  }, 45000)

  it.each(['playwright', 'selenium'] as const)(
    'compares emitted %s source against the recorded storage semantics',
    async target => {
      for (const steps of [passing, mismatch(assertLocal), mismatch(assertSession)]) {
        const emitted = compileNativePlan({ version: 1, baseUrl, steps }, target)
        expect(emitted.compiler.version).toBe('3')
        const file = path.join(directory, emitted.filename)
        await writeFile(file, emitted.source)
        const result = await exec(process.execPath, [file], {
          timeout: 40000,
          env: {
            ...process.env,
            NODE_PATH: [path.join(process.cwd(), 'node_modules'), process.env.NODE_PATH]
              .filter(Boolean)
              .join(path.delimiter),
          },
        }).then(
          ({ stdout }) => ({ code: 0, stdout }),
          error => ({ code: error.code, stdout: error.stdout }),
        )
        expect(result.code, result.stdout).toBe(steps === passing ? 0 : 1)
        expect(result.stdout).not.toContain(observedOnly)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({
          target,
          planHash: emitted.planHash,
          status: steps === passing ? 'PASSED' : 'FAILED',
        })
        if (steps === passing) {
          expect(report.steps.map((row: { stepId: string; status: string }) => [row.stepId, row.status])).toEqual(
            steps.map(current => [current.stepId, 'PASSED']),
          )
          for (const [index, current] of steps.entries()) {
            if (current.operationId === assertLocal || current.operationId === assertSession) {
              expect(report.steps[index]).toEqual({
                stepId: current.stepId,
                status: 'PASSED',
                expected: current.inputs.expected,
                observed: 'The stored value matched the approved expectation.',
              })
            }
            if ([setLocal, setSession, clear].includes(current.operationId)) {
              expect(report.steps[index]).toEqual({ stepId: current.stepId, status: 'PASSED' })
            }
          }
        } else {
          expect(report.steps).toEqual([
            { stepId: 'open', status: 'PASSED' },
            {
              stepId: 'mismatch',
              status: 'FAILED',
              expected: 'approved replacement',
              observed: 'The stored value did not match the approved expectation.',
            },
            { stepId: 'skipped-clear', status: 'SKIPPED' },
          ])
        }
      }
    },
    90000,
  )
})
