import { createHash } from 'node:crypto'
import { z } from 'zod'
import seleniumPackageLock from './selenium-lock.json'
import { seleniumNativeReporter } from './selenium-result'
import { seleniumLifecycleSource } from './selenium-lifecycle'
import { extendedSeleniumOperations, extendedSeleniumActionSource } from './selenium-actions-extended'

type Input = string | number | boolean | string[]
type ActionReference = { id: string; version: string; definitionHash: string }
type Step = {
  stepId: string
  operationId: string
  version: '1'
  locatorMode?: 'strict' | 'journey'
  inputs: Record<string, Input>
  action: ActionReference
}
type Case = { caseId: string; scenarioRevisionId: string; title: string; steps: Step[] }
type File = { path: string; source: string }

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const reference = z.object({ id, version: id, definitionHash: z.string().regex(/^(?:sha256:)?[0-9a-f]{64}$/) }).strict()
const input = z.union([z.string(), z.number().finite(), z.boolean(), z.array(z.string())])
const step = z
  .object({
    stepId: id,
    operationId: id,
    version: z.literal('1'),
    locatorMode: z.enum(['strict', 'journey']).optional(),
    inputs: z.record(z.string(), input),
    action: reference,
  })
  .strict()
const testCase = z
  .object({
    caseId: id,
    scenarioRevisionId: id,
    title: z.string().min(1).max(500),
    steps: z.array(step).min(1).max(128),
  })
  .strict()
const plan = z.object({ cases: z.array(testCase).min(1).max(256), changesData: z.boolean().optional() }).strict()

const text = z.string().max(2000)
// The first slice deliberately excludes Playwright's custom selector syntax. Native engine selection
// must not reinterpret saved locators: admit simple reviewed CSS and reject everything else.
const selector = z.string().regex(/^(?:css=)?(?:[.#][A-Za-z_][A-Za-z0-9_-]*|[a-z][a-z0-9-]*)$/)
const path = text.regex(/^\/(?![/\\])/).refine(value => !/[\\\r\n\t]/.test(value))
const operations = {
  navigate: ['browser.navigation.navigate.to.environment.base.url', z.object({}).strict(), 'navigate', false],
  goto: ['browser.navigation.goto', z.object({ url: path }).strict(), 'goToPath', false],
  reload: ['browser.navigation.reload', z.object({}).strict(), 'reload', false],
  title: ['browser.browser.assertion.assert.page.title', z.object({ expected: text }).strict(), 'assertTitle', false],
  fullUrl: ['browser.browser.assertion.assert.full.url', z.object({ expected: text }).strict(), 'assertFullUrl', false],
  urlContains: [
    'browser.browser.assertion.assert.url.contains',
    z.object({ expected: text }).strict(),
    'assertUrlContains',
    false,
  ],
  targetText: ['browser.assertions.text', z.object({ target: selector, text }).strict(), 'assertTextContains', false],
  contains: [
    'browser.assertions.text-contains',
    z.object({ elementName: selector, shouldContain: z.boolean(), elementText: text }).strict(),
    'assertTextContainment',
    false,
  ],
  equals: [
    'browser.text.assertion.assert.element.equals.text',
    z.object({ elementName: selector, shouldEqual: z.boolean(), elementText: text }).strict(),
    'assertTextEquality',
    false,
  ],
  value: ['browser.assertions.value', z.object({ target: selector, value: text }).strict(), 'assertValue', false],
  waitMs: [
    'browser.waits.timeout',
    z.object({ timeout: z.number().finite().min(0).max(300000) }).strict(),
    'waitMilliseconds',
    false,
  ],
  waitSeconds: [
    'browser.waits.duration',
    z.object({ duration: z.number().finite().min(0).max(300) }).strict(),
    'waitSeconds',
    false,
  ],
  click: ['browser.mouse.click', z.object({ target: selector }).strict(), 'click', true],
  clear: ['browser.input.clear', z.object({ elementName: selector }).strict(), 'clear', true],
  fill: [
    'browser.forms.fill',
    z.object({ target: selector, value: text.refine(value => !/[\r\n\t\uE000-\uF8FF]/.test(value)) }).strict(),
    'fill',
    true,
  ],
} as const

const byId = new Map<string, readonly [string, z.ZodType, string, boolean]>(
  [...Object.values(operations), ...extendedSeleniumOperations].map(entry => [entry[0], entry]),
)
export const seleniumSupportedOperationIds = [...byId.keys()].sort()
export const isNativeSeleniumMutating = (id: string) => byId.get(id)?.[3] === true
const actions = `// Reviewed reusable Selenium WebDriver functions. No Cucumber or Playwright.
const { By } = require('selenium-webdriver')
const assert = require('node:assert/strict')
const css = selector => selector.replace(/^css=/, '')

async function one(driver, selector) {
  return driver.wait(async () => {
    const items = await driver.findElements(By.css(css(selector)))
    if (items.length > 1) throw new Error('Reviewed selector resolved to multiple elements')
    return items[0] || false
  }, 5000, 'Reviewed selector did not resolve to one element')
}
async function navigate({driver, baseURL}) { await driver.get(baseURL) }
async function goToPath({driver, baseURL}, {url}) {
  const target = new URL(url, baseURL)
  if (target.origin !== new URL(baseURL).origin) throw new Error('Path must remain on the selected deployment')
  await driver.get(target.href)
}
async function reload({driver}) { await driver.navigate().refresh() }
async function assertTitle({driver}, {expected}) { assert.equal(await driver.getTitle(), expected) }
async function assertFullUrl({driver}, {expected}) { assert.equal(await driver.getCurrentUrl(), expected) }
async function assertUrlContains({driver}, {expected}) {
  const observed = await driver.getCurrentUrl()
  assert.ok(observed.includes(expected), 'URL did not include expected value')
}
async function assertTextContains({driver}, {target, text}) {
  const observed = await (await one(driver, target)).getProperty('textContent')
  assert.ok(observed.includes(text), 'Expected ' + JSON.stringify(text) + '; observed ' + JSON.stringify(observed))
}
async function assertTextContainment({driver}, {elementName, shouldContain, elementText}) {
  const content = await (await one(driver, elementName)).getProperty('textContent')
  assert.equal(content.includes(elementText), shouldContain, 'Expected text ' + (shouldContain ? 'containing ' : 'excluding ') + JSON.stringify(elementText) + '; observed ' + JSON.stringify(content))
}
async function assertTextEquality({driver}, {elementName, shouldEqual, elementText}) {
  const content = await (await one(driver, elementName)).getProperty('textContent')
  if (shouldEqual) assert.equal(content, elementText)
  else assert.notEqual(content, elementText)
}
async function assertValue({driver}, {target, value}) {
  assert.equal(await (await one(driver, target)).getProperty('value'), value)
}
async function waitMilliseconds({driver}, {timeout}) { await driver.sleep(timeout) }
async function waitSeconds({driver}, {duration}) { await driver.sleep(duration * 1000) }
async function click({driver}, {target}) { await (await one(driver, target)).click() }
async function clear({driver}, {elementName}) { await (await one(driver, elementName)).clear() }
async function fill({driver}, {target, value}) {
  const element = await one(driver, target)
  await element.clear()
  if (value !== '') await element.sendKeys(value)
}
module.exports = { navigate, goToPath, reload, assertTitle, assertFullUrl, assertUrlContains,
  assertTextContains, assertTextContainment, assertTextEquality, assertValue, waitMilliseconds, waitSeconds, click, clear, fill }
`

const format = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const literal = (value: unknown) => JSON.stringify(value)
const sha = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex')

/** Build native test files once for the reviewed scenario. Consumers copy and hash these exact bytes. */
export function prepareSeleniumArtifact(value: { cases: Case[]; changesData?: boolean }) {
  const { cases, changesData = false } = plan.parse(value)
  if (new Set(cases.map(c => c.caseId)).size !== cases.length) throw new Error('Duplicate case ID')
  const files: File[] = [
    { path: 'actions.cjs', source: actions + extendedSeleniumActionSource },
    { path: 'reporter.cjs', source: seleniumNativeReporter },
    { path: 'lifecycle.cjs', source: seleniumLifecycleSource },
    {
      path: 'package.json',
      source: format({
        name: 'appraise-selenium-native',
        version: '1.0.0',
        private: true,
        type: 'commonjs',
        engines: { node: '>=22' },
        scripts: { test: 'node --test --test-reporter=./reporter.cjs tests/*.test.cjs' },
        devDependencies: { 'selenium-webdriver': '4.55.0' },
      }),
    },
    { path: 'package-lock.json', source: format(seleniumPackageLock) },
  ]
  let mutates = false
  const stepMappings: Array<{ caseId: string; scenarioRevisionId: string; stepId: string; action: ActionReference }> =
    []
  const specs = cases.map(c => {
    if (new Set(c.steps.map(s => s.stepId)).size !== c.steps.length) throw new Error('Duplicate step ID')
    const lines = c.steps.map((s, index) => {
      const entry = byId.get(s.operationId)
      if (!entry) throw new Error('Unsupported Selenium operation: ' + s.operationId)
      if (index === 0 && entry[2] !== 'navigate' && entry[2] !== 'goToPath')
        throw new Error('First operation must open deployment')
      // Journey action-result attribution needs separate qualification. Do not silently use strict semantics.
      if (s.locatorMode === 'journey' && entry[2] !== 'goToPath')
        throw new Error('Journey Selenium operation not qualified: ' + s.operationId)
      const inputs = entry[1].parse(s.inputs)
      mutates ||= entry[3]
      stepMappings.push({
        caseId: c.caseId,
        scenarioRevisionId: c.scenarioRevisionId,
        stepId: s.stepId,
        action: s.action,
      })
      return `    // Action ${literal(s.action)}\n    await actions.${entry[2]}(context, ${literal(inputs)})\n`
    })
    // Test names carry stable case/step IDs. Failed steps throw naturally and do not run successors.
    const calls = lines
      .map(
        (line, i) =>
          `    {\n      const started = performance.now()\n      const identity = ${literal({ caseId: c.caseId, stepId: c.steps[i].stepId })}\n      try {\n${line}        record({...identity, status:'passed', durationMs:performance.now()-started})\n      } catch (error) {\n        const message = String(error?.message ?? error).slice(0,4000)\n        record({...identity,status:error?.code === 'ERR_ASSERTION'?'failed':'error',durationMs:performance.now()-started,error:message})\n        throw new Error(${literal('Step ' + c.steps[i].stepId + ' failed')} + ': ' + message, {cause:error})\n      }\n    }\n`,
      )
      .join('')
    return { c, calls }
  })
  if (mutates && !changesData)
    throw new Error('Selenium plan contains a modifying operation; explicit changesData classification required')
  for (const { c, calls } of specs) {
    const source = `const { test } = require('node:test')
const { Builder } = require('selenium-webdriver')
const chrome = require('selenium-webdriver/chrome')
const actions = require('../actions.cjs')
const {createBrowserLifecycle} = require('../lifecycle.cjs')

test(${literal(c.caseId + ': ' + c.title)}, {skip: ${mutates ? "process.env.APPRAISE_ALLOW_CHANGES !== 'true'" : 'false'}}, async t => {
  const record = event => t.diagnostic('APPRAISE_SELENIUM_STEP ' + JSON.stringify(event))
  const recordLifecycle = event => t.diagnostic('APPRAISE_SELENIUM_LIFECYCLE ' + JSON.stringify({caseId:${literal(c.caseId)},event}))
  const target = new URL(process.env.APPRAISE_BASE_URL)
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash)
    throw new Error('Invalid deployment target')
  const options = new chrome.Options().addArguments('--headless=new')
  if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN)
  const builder = new Builder().forBrowser('chrome').setChromeOptions(options)
  if (process.env.CHROMEDRIVER_PATH) builder.setChromeService(new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH))
  const lifecycle = createBrowserLifecycle()
  await lifecycle.launch()
  recordLifecycle('launch-intent')
  const driver = await builder.build()
  recordLifecycle('session-created')
  try {
    await driver.manage().setTimeouts({pageLoad: 15000, script: 15000, implicit: 0})
    const context = {driver, baseURL: target.href}
${calls}  } finally {
    await driver.quit()
    recordLifecycle('driver-quit-completed')
    await lifecycle.closed()
  }
})
`
    files.push({ path: 'tests/' + sha(c.caseId).slice(7) + '.test.cjs', source })
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return {
    engine: 'selenium' as const,
    files,
    stepMappings,
    entrypoint: [
      'node',
      '--test',
      '--test-reporter=./reporter.cjs',
      ...files.filter(f => f.path.startsWith('tests/')).map(f => f.path),
    ],
    sourceHash: sha(format(files.map(f => [f.path, sha(f.source)]))),
  }
}
