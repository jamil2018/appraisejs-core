import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { compileNativePlan, nativeOperation } from './compiler'

const exec = promisify(execFile)
const hiddenId = 'browser.assertions.hidden'
const waitId = 'browser.wait.wait.for.element.to.disappear'
const storeId = 'browser.browser.state.set.local.storage.value'
const transitionKey = 'change-fixture-receipt'
const observedOnly = 'synthetic-unreported-receipt'
const fixture = `<!doctype html><meta charset="utf-8">
<span class="duplicate" hidden>${observedOnly}</span><div id="host"></div><script>
const outer = document.getElementById('host').attachShadow({mode:'open'})
outer.innerHTML = '<div id="nested"></div>'
const root = outer.getElementById('nested').attachShadow({mode:'open'})
root.innerHTML = '<span id="changing">${observedOnly}</span><span class="duplicate" hidden>copy</span>'
const store = Storage.prototype.setItem
Storage.prototype.setItem = function(key,value) {
  store.call(this,key,value)
  if(this !== localStorage || key !== ${JSON.stringify(transitionKey)}) return
  const current=root.getElementById('changing')
  switch(value) {
    case 'hide': current.hidden=true; break
    case 'remove': current.remove(); break
    case 'reveal': current.hidden=false; break
    case 'attach': {
      if(current) throw Error('Receipt already exists')
      const next=document.createElement('span')
      next.id='changing'; next.textContent=${JSON.stringify(observedOnly)}
      root.append(next); break
    }
    default: throw Error('Unknown fixture transition')
  }
}
</script>`
const observations = {
  absent: 'No element matched the approved selector.',
  hidden: 'The matched target was hidden.',
  visible: 'The matched target was visible.',
  duplicate: 'The selector matched more than one element.',
} as const

type Step = {
  stepId: string
  operationId: string
  version: '1'
  locatorMode?: 'strict'
  inputs: Record<string, string>
}
type Observation = keyof typeof observations
type Entry = { step: Step; observation?: Observation }
function assertHidden(stepId: string, target: string, observation: Observation): Entry {
  return {
    step: { stepId, operationId: hiddenId, version: '1', locatorMode: 'strict', inputs: { target } },
    observation,
  }
}
function change(value: string): Entry {
  return {
    step: { stepId: value + '-receipt', operationId: storeId, version: '1', inputs: { key: transitionKey, value } },
  }
}
const subject = '#changing'
const cases = [
  [
    assertHidden('initially-absent', '#missing', 'absent'),
    change('hide'),
    assertHidden('after-hide', subject, 'hidden'),
    change('remove'),
    assertHidden('after-remove', subject, 'absent'),
  ],
  [
    change('hide'),
    assertHidden('before-reveal', subject, 'hidden'),
    change('reveal'),
    assertHidden('after-reveal', subject, 'visible'),
  ],
  [
    change('remove'),
    assertHidden('before-attach', subject, 'absent'),
    change('attach'),
    assertHidden('after-attach', subject, 'visible'),
  ],
  [assertHidden('two-hidden-matches', '.duplicate', 'duplicate')],
]
function canonical(page: Page, baseUrl: string, step: Step, onResolve?: () => void) {
  return executeBrowserOperation(step.operationId + '@1', {
    world: { page },
    baseUrl,
    inputs: step.inputs,
    resolveLocator: ref => page.locator(String(ref)),
    resolveSelector: ref => {
      onResolve?.()
      return String((ref as { id: string }).id)
    },
  })
}

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('instantaneous loopback hidden assertion', () => {
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(fixture),
  )
  let directory: string
  let baseUrl: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-hidden-assertion-'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback fixture')
    baseUrl = 'http://127.0.0.1:' + address.port + '/receipt'
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { force: true, recursive: true })
  })

  it('compares same-run snapshots through the canonical handler', async () => {
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    try {
      const page = await browser.newPage()
      for (const entries of cases) {
        await page.goto(baseUrl)
        for (const { step, observation } of entries) {
          const run = canonical(page, baseUrl, step)
          if (observation === 'visible')
            await expect(run, step.stepId).rejects.toMatchObject({ code: 'operation_assertion_failed' })
          else if (observation === 'duplicate') await expect(run, step.stepId).rejects.toThrow(/strict mode violation/)
          else await run
        }
      }
      // The snapshot fails while the receipt is visible. The distinct legacy wait may span the subsequent change.
      await page.goto(baseUrl)
      page.setDefaultTimeout(3000)
      await expect(canonical(page, baseUrl, assertHidden('snapshot', subject, 'visible').step)).rejects.toMatchObject({
        code: 'operation_assertion_failed',
      })
      let signal!: () => void
      const resolved = new Promise<void>(resolve => {
        signal = resolve
      })
      const wait = canonical(
        page,
        baseUrl,
        { stepId: 'wait', version: '1', operationId: waitId, inputs: { elementName: subject } },
        signal,
      )
      await Promise.all([
        wait,
        (async () => {
          await resolved
          expect(await page.locator(subject).isVisible()).toBe(true)
          await canonical(page, baseUrl, change('hide').step)
        })(),
      ])
    } finally {
      await browser.close()
    }
  }, 45000)

  it.each(['playwright', 'selenium'] as const)(
    'records each hidden snapshot separately through emitted %s source',
    async target => {
      const open = { stepId: 'open', version: '1', operationId: nativeOperation.navigate, inputs: {} }
      expect(() =>
        compileNativePlan(
          {
            version: 1,
            baseUrl,
            steps: [
              open,
              {
                stepId: 'wait',
                version: '1',
                operationId: waitId,
                locatorMode: 'strict',
                inputs: { elementName: subject },
              },
            ],
          },
          target,
        ),
      ).toThrow(/Unsupported native operation/)
      for (const entries of cases) {
        const tail = assertHidden('tail', '#missing', 'absent')
        const emitted = compileNativePlan(
          { version: 1, baseUrl, steps: [open, ...entries.map(entry => entry.step), tail.step] },
          target,
        )
        expect(emitted.compiler.version).toBe('8')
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
        const last = entries.at(-1)!.observation
        const status = last === 'visible' ? 'FAILED' : last === 'duplicate' ? 'ERROR' : 'PASSED'
        expect(result.code, result.stdout).toBe(status === 'PASSED' ? 0 : status === 'FAILED' ? 1 : 2)
        expect(result.stdout).not.toContain(observedOnly)
        const report = JSON.parse(result.stdout)
        expect(report).toMatchObject({ target, status, planHash: emitted.planHash })
        expect(report.steps).toEqual([
          { stepId: open.stepId, status: 'PASSED' },
          ...entries.map(({ step, observation }) => ({
            stepId: step.stepId,
            status: observation === 'visible' ? 'FAILED' : observation === 'duplicate' ? 'ERROR' : 'PASSED',
            ...(observation ? { expected: 'Hidden or absent', observed: observations[observation] } : {}),
          })),
          status === 'PASSED'
            ? {
                stepId: tail.step.stepId,
                status: 'PASSED',
                expected: 'Hidden or absent',
                observed: observations.absent,
              }
            : { stepId: tail.step.stepId, status: 'SKIPPED' },
        ])
      }
    },
    120000,
  )
})
