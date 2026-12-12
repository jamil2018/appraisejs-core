import { createHash } from 'node:crypto'
import { z } from 'zod'

import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { chromiumOriginGuard } from './chromium-origin-guard'

import { nativeContracts, nativeOperation, type CompilerVersion } from './capabilities'
import { emitStorageStep } from './storage'
import { emitStrictLocatorStep, strictLocatorRuntime } from './strict-locator'
import { emitPageStep, pageCapabilities, seleniumPageViewportSetup } from './page-capabilities'

export { nativeOperation }
const nativeCompilerIdentity = { id: 'appraise.native', version: '1' } as const

export type NativeTarget = 'playwright' | 'selenium'
const identifier = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const stepSchema = z
  .object({
    stepId: identifier,
    operationId: identifier,
    version: z.literal('1'),
    locatorMode: z.literal('strict').optional(),
    inputs: z.record(z.string(), z.union([z.string().max(2000), z.number().finite(), z.boolean()])),
  })
  .strict()
const planSchema = z
  .object({
    version: z.literal(1),
    baseUrl: z.string().max(2048).url(),
    steps: z.array(stepSchema).min(1).max(128),
  })
  .strict()
export type NativePlan = z.infer<typeof planSchema>
type Step = NativePlan['steps'][number]

const digest = (value: string) => 'sha256:' + createHash('sha256').update(value, 'utf8').digest('hex')
const literal = (value: string | number | boolean) => JSON.stringify(value)

function emitStep(step: Step, target: NativeTarget) {
  if (step.locatorMode === 'strict') {
    const emitted = emitStrictLocatorStep(step.operationId, step.inputs)
    if (!emitted) throw new Error('Unsupported strict locator operation.')
    return emitted
  }
  const pw = target === 'playwright'
  switch (step.operationId) {
    case nativeOperation.navigate:
      return pw
        ? "await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs })"
        : 'await driver.get(baseUrl)'
    case nativeOperation.reload:
      return pw ? "await page.reload({ waitUntil: 'load', timeout: timeoutMs })" : 'await driver.navigate().refresh()'
    case nativeOperation.title: {
      const input = step.inputs
      return `const expected = ${literal(input.expected)}
    const actual = await ${pw ? 'page.title()' : 'driver.getTitle()'}
    return { status: actual === expected ? 'PASSED' : 'FAILED', expected, observed: diagnosticExcerpt(actual) }`
    }
    case nativeOperation.fullUrl:
    case nativeOperation.urlContains: {
      const input = step.inputs
      const predicate =
        step.operationId === nativeOperation.fullUrl ? 'actual === expected' : 'actual.includes(expected)'
      return `const expected = ${literal(input.expected)}
    const actual = await currentUrl()
    const matched = ${predicate}
    return { status: matched ? 'PASSED' : 'FAILED', expected, observed: matched ? 'The current URL matched the approved expectation.' : 'The current URL did not match the approved expectation.' }`
    }
    case nativeOperation.text: {
      const input = step.inputs
      const selector = literal(input.target)
      // Use light-DOM querySelectorAll on both backends; Selenium getText() would drop hidden text.
      // Resolve one element with a bounded wait. Multiple matches cannot identify an approved single target.
      return `const expected = ${literal(input.text)}
    const snapshot = await readSingleText(${selector})
    if (!snapshot.found) return { status: 'ERROR', expected, observed: 'The selector did not resolve to exactly one element.' }
    const contains = snapshot.value.includes(expected)
    return { status: contains ? 'PASSED' : 'FAILED', expected, observed: contains ? 'Target text contained the expected value.' : 'Target text did not contain the expected value.' }`
    }
    case nativeOperation.waitMilliseconds:
    case nativeOperation.waitSeconds: {
      const milliseconds =
        step.operationId === nativeOperation.waitMilliseconds
          ? Number(step.inputs.timeout)
          : Number(step.inputs.duration) * 1000
      return pw ? `await page.waitForTimeout(${milliseconds})` : `await driver.sleep(${milliseconds})`
    }
    default:
      return (
        emitPageStep(step.operationId, step.inputs, target) ?? emitStorageStep(step.operationId, step.inputs, target)
      )
  }
}

const playwrightLaunch = (options: string) => `const { chromium } = runtimeRequire('playwright')
  observeBrowser('launch-intent')
  const browser = await chromium.launch({ ${options} })
  close = () => browser.close()
  const page = await browser.newPage()
  const currentUrl = () => page.url()`

const launch = {
  playwright: playwrightLaunch(
    "headless: true, args: proxy.args, chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1', executablePath: process.env.CHROME_BIN || undefined",
  ),
  selenium: `const { Builder } = runtimeRequire('selenium-webdriver')
  const chrome = runtimeRequire('selenium-webdriver/chrome')
  const options = new chrome.Options().addArguments('--headless=new', '--disable-dev-shm-usage', ...proxy.args)
  if (process.env.APPRAISE_QA_NO_SANDBOX === '1') options.addArguments('--no-sandbox')
  if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN)
  const builder = new Builder().forBrowser('chrome').setChromeOptions(options)
  if (process.env.CHROMEDRIVER_PATH) builder.setChromeService(new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH))
  observeBrowser('launch-intent')
  const driver = await builder.build()
  close = () => driver.quit()
  await driver.manage().setTimeouts({ pageLoad: timeoutMs, script: timeoutMs, implicit: 0 })
  const currentUrl = () => driver.getCurrentUrl()`,
}

function textReader(target: NativeTarget) {
  const read = target === 'playwright' ? 'page.evaluate(probe, selector)' : 'driver.executeScript(probe, selector)'
  return `async function readSingleText(selector) {
    const deadline = Date.now() + timeoutMs
    function probe(css) {
      const elements = document.querySelectorAll(css)
      return { count: elements.length, value: elements.length === 1 ? elements[0].textContent || '' : '' }
    }
    do {
      const result = await ${read}
      if (result.count === 1) return { found: true, value: result.value }
      if (result.count > 1) break
      await new Promise(resolve => setTimeout(resolve, 50))
    } while (Date.now() < deadline)
    return { found: false }
  }`
}

const portableBaseUrl = 'https://appraise-export.invalid/'
export const portableTargetVariable = 'APPRAISE_BASE_URL'

/** The portable entry names the deployment input and never reads the app's environment records. */
export function compilePortablePlaywrightPlan(steps: NativePlan['steps']) {
  const reviewSteps: PortableReviewStep[] = []
  const compiled = compile({ version: 1, baseUrl: portableBaseUrl, steps }, 'playwright', true, reviewSteps)
  return { ...compiled, reviewSteps }
}

/** Compile a preview-only grouping of the approved portable assertions, preserving order and inputs. */
export function compilePortableLocalHelperPreview(steps: NativePlan['steps']) {
  const operations = steps.map(step => step.operationId)
  if (
    JSON.stringify(operations) !==
    JSON.stringify([nativeOperation.navigate, nativeOperation.urlContains, nativeOperation.title])
  )
    throw new Error('Local helper preview requires the approved route and title assertions.')
  return compile({ version: 1, baseUrl: portableBaseUrl, steps }, 'playwright', true, undefined, true)
}

/** Compile validated, normalized reviewed steps. User values enter source only as quoted JSON data. */
export function compileNativePlan(input: unknown, target: NativeTarget) {
  return compile(input, target, false)
}

type PortableReviewStep = Pick<Step, 'stepId' | 'operationId'> & { firstLine: number; lastLine: number }

function recordStepLines(plan: NativePlan, rendered: string[], prefix: string, out: PortableReviewStep[]) {
  let firstLine = prefix.split('\n').length
  for (const [index, body] of rendered.entries()) {
    const { stepId, operationId } = plan.steps[index]
    const lastLine = firstLine + body.split('\n').length - 1
    out.push({ stepId, operationId, firstLine, lastLine })
    firstLine = lastLine + 1
  }
}

function compile(
  input: unknown,
  target: NativeTarget,
  portable: boolean,
  reviewSteps?: PortableReviewStep[],
  localHelperPreview = false,
) {
  if (target !== 'playwright' && target !== 'selenium') throw new Error('Unsupported native framework.')
  const plan = planSchema.parse(input)
  const url = new URL(plan.baseUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Native plan requires an HTTP(S) target without credentials, query or fragment.')
  if (new Set(plan.steps.map(step => step.stepId)).size !== plan.steps.length)
    throw new Error('Native plan step IDs must be unique.')
  if (plan.steps[0].operationId !== nativeOperation.navigate)
    throw new Error('The first step must open the frozen target.')
  if (portable && (target !== 'playwright' || plan.baseUrl !== portableBaseUrl))
    throw new Error('Portable compilation requires Playwright and a named deployment input.')
  const planHash = digest(canonicalContractJson(portable ? { ...plan, deploymentInput: portableTargetVariable } : plan))
  const getRuntime = portable
    ? 'const runtimeRequire = require'
    : "const runtimeRequire = process.argv[2] ? require('node:module').createRequire(process.argv[2]) : require"
  const targetSource = portable ? `process.env.${portableTargetVariable}` : literal(plan.baseUrl)
  const launchSource = portable ? playwrightLaunch('headless: true, args: proxy.args') : launch[target]
  const deploymentCheck = portable
    ? `  const url = new URL(baseUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Invalid deployment target.')
`
    : ''
  let version: CompilerVersion = '1'
  const rendered = plan.steps.map((step, index) => {
    const contract = nativeContracts.get(step.operationId)
    if (!contract)
      throw new Error(`Unsupported native operation ${step.operationId}@${step.version} in step ${step.stepId}.`)
    contract.inputs.parse(step.inputs)
    const legacyText = step.operationId === nativeOperation.text && !step.locatorMode
    if (!legacyText && Boolean(step.locatorMode) !== Boolean(contract.locator))
      throw new Error('The operation requires its qualified locator mode.')
    const requiredVersion = legacyText ? '1' : contract.compilerVersion
    if (Number(requiredVersion) > Number(version)) version = requiredVersion
    const code = emitStep(step, target)
    return `  await step(${index}, async () => {
    ${code}
  })`
  })
  const hasText = plan.steps.some(step => step.operationId === nativeOperation.text && !step.locatorMode)
  const strictRuntime = plan.steps.some(step => step.locatorMode) ? strictLocatorRuntime(target, version) + '\n  ' : ''
  const viewportSetup =
    target === 'selenium' && plan.steps.some(step => step.operationId === pageCapabilities[0].id)
      ? '\n  ' + seleniumPageViewportSetup
      : ''
  const prefix = `'use strict'
// Generated from a reviewed AppraiseJS plan. Run with Node 22 and ${target === 'selenium' ? 'selenium-webdriver' : 'playwright'}.
${getRuntime}
const timeoutMs = 5000
const baseUrl = ${targetSource}
const report = { version: 1, target: ${literal(target)}, planHash: ${literal(planHash)}, status: 'PASSED',
  steps: ${JSON.stringify(plan.steps.map(step => ({ stepId: step.stepId, status: 'SKIPPED' })))} }

function diagnosticExcerpt(value) {
  const safe = String(value).replace(/(?:https?:\\/\\/)[^\\s/@]+@/gi, '[redacted URL]')
    .replace(/(?:password|secret|token|credential|authorization)\\s*[:=]\\s*[^\\s]+|bearer\\s+[^\\s]+/gi, '[redacted]')
    .replace(/[\\u0000-\\u001f\\u007f]/g, ' ')
  return safe.length > 160 ? safe.slice(0, 160) + '…' : safe
}

function observeBrowser(state) {
  try {
    if (process.channel) return
    const fs = require('node:fs')
    const descriptor = fs.fstatSync(3)
    if (descriptor.isFIFO() || descriptor.isSocket()) fs.writeSync(3, 'appraise.browser.' + state + '.v1\\n')
  } catch { /* Direct executions have no owned supervisor pipe. */ }
}
${chromiumOriginGuard}

let close
let closing
let interrupted = false
let proxy
async function closeBrowser() {
  if (!close) return
  closing ??= close().then(() => observeBrowser('closed'))
  await closing
}
process.once('SIGTERM', () => {
  interrupted = true
  report.status = 'ERROR'
  closeBrowser().catch(() => {})
})
async function run() {
${deploymentCheck}  proxy = await startOriginProxy(baseUrl)
  ${launchSource}${viewportSetup}
  if (interrupted) return
  ${hasText ? textReader(target) : ''}
  ${strictRuntime}async function step(index, execute) {
    if (report.status !== 'PASSED') return
    const row = report.steps[index]
    try {
      if (index > 0 && new URL(await currentUrl()).origin !== new URL(baseUrl).origin) throw new Error('scope')
      const result = await execute()
      if (new URL(await currentUrl()).origin !== new URL(baseUrl).origin) throw new Error('scope')
      Object.assign(row, result || { status: 'PASSED' })
    } catch {
      row.status = 'ERROR'
      row.observed = 'The browser could not complete the reviewed operation within its target and time limit.'
    }
    report.status = interrupted ? 'ERROR' : row.status
  }
`
  if (reviewSteps) recordStepLines(plan, rendered, prefix, reviewSteps)
  const source =
    prefix +
    (localHelperPreview
      ? [
          rendered[0],
          '  { // Scenario-local helper: Verify route and title',
          ...rendered.slice(1),
          '  } // End scenario-local helper',
        ].join('\n')
      : rendered.join('\n')) +
    `
}

run().catch(() => { report.status = 'ERROR' }).finally(async () => {
  try { await closeBrowser() } catch { report.status = 'ERROR' }
  try { if (proxy) await proxy.close() } catch { report.status = 'ERROR' }
  process.stdout.write(JSON.stringify(report) + '\\n')
  process.exitCode = report.status === 'PASSED' ? 0 : report.status === 'FAILED' ? 1 : 2
})
`
  return {
    compiler: { id: nativeCompilerIdentity.id, version },
    target,
    filename: `appraise.${target}.cjs`,
    source,
    planHash,
    sourceHash: digest(source),
  }
}
