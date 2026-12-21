import { After, AfterAll, AfterStep, Before, BeforeAll, BeforeStep, setDefaultTimeout } from '@cucumber/cucumber'
import { config } from 'dotenv'
import { fstatSync, writeSync } from 'node:fs'
import { promises as fs } from 'fs'
import { chromium, firefox, webkit, ChromiumBrowser, FirefoxBrowser, WebKitBrowser } from 'playwright'
import { getAutomationScreenshotDir, getAutomationTraceDir, toProjectRelativePath } from './paths.ts'
import { BrowserName } from './types.ts'
import { startRuntimeTrace, stopRuntimeTrace } from './trace-policy.ts'
import { CustomWorld } from './world.ts'
import { guardVerifiedRun, type VerifiedRun } from './verified-run.ts'

let policies: Map<string, VerifiedRun> | undefined
const caseIds = new WeakMap<CustomWorld, string>()
const verified = new WeakMap<CustomWorld, Awaited<ReturnType<typeof guardVerifiedRun>>>()
/** Called once by the sealed capsule support module, before Cucumber creates its first world. */
export function installVerifiedRun(input: VerifiedRun | VerifiedRun[]) {
  const entries = Array.isArray(input) ? input : [input]
  if (
    policies ||
    launchPromise ||
    !entries.length ||
    entries.some(p => !p?.caseId) ||
    new Set(entries.map(p => p.caseId)).size !== entries.length
  )
    throw new Error('Unexpected verified run policy.')
  policies = new Map(entries.map(p => ['@tc_' + p.caseId, p]))
}

config()

const SCREENSHOT_ATTACHMENT_MEDIA_TYPE = 'application/vnd.appraisejs.report-step-screenshot+json'
const VERIFIED_HEADING_ATTACHMENT_MEDIA_TYPE = 'application/vnd.appraisejs.verified-heading+json'
const VERIFIED_LINK_ATTACHMENT_MEDIA_TYPE = 'application/vnd.appraisejs.verified-link+json'
type RuntimeBrowser = ChromiumBrowser | FirefoxBrowser | WebKitBrowser
let browser: RuntimeBrowser
let launchPromise: Promise<RuntimeBrowser> | undefined
let closePromise: Promise<void> | undefined
let stopping = false
let currentScenarioStatus = 'unknown'

// The managed supervisor supplies a private pipe at fd 3. Ordinary runtimes
// have no such pipe; a Node IPC socket is deliberately never written to.
function reportBrowserState(state: 'stop-ready' | 'launch-intent' | 'closed' | 'launch-skipped'): void {
  try {
    if (process.channel) {
      if (process.platform === 'win32' && process.env.TEST_RUN_ID && process.connected)
        process.send?.(`appraise.browser.${state}.v1`, () => {})
      return
    }
    const descriptor = fstatSync(3)
    if (descriptor.isFIFO() || descriptor.isSocket()) writeSync(3, `appraise.browser.${state}.v1\n`)
  } catch {
    // An absent private pipe is normal for direct, non-managed Cucumber runs.
  }
}

async function closeBrowser(): Promise<void> {
  if (!launchPromise) return
  closePromise ??= (async () => {
    const launched = await launchPromise
    await launched.close()
    reportBrowserState('closed')
  })()
  await closePromise
}

if (process.platform === 'win32' && process.channel && process.env.TEST_RUN_ID) {
  process.on('message', message => {
    if ((message as { type?: string } | null)?.type !== 'appraise.browser.stop.v1') return
    if (stopping) return
    stopping = true
    if (!launchPromise) {
      // Flush the private IPC acknowledgement before exit; a callback failure
      // leaves the supervisor without proof and therefore fails closed.
      const deadline = setTimeout(() => process.exit(143), 500)
      if (!process.connected) return process.exit(143)
      process.send?.('appraise.browser.launch-skipped.v1', () => {
        clearTimeout(deadline)
        process.exit(143)
      })
      return
    }
    void closeBrowser().finally(() => process.exit(143))
  })
  process.channel.unref()
} else if (process.platform !== 'win32') {
  process.on('SIGTERM', () => {
    if (stopping) return
    stopping = true
    if (!launchPromise) {
      // No launch can begin after this synchronous admission fence. This is
      // explicit no-browser evidence, distinct from a successful close().
      reportBrowserState('launch-skipped')
      process.exit(143)
    }
    // A browser can be detached before Playwright finishes its handshake. Let
    // Node run Playwright's exit cleanup before the supervisor's 1.5s escalation.
    // Only a successful closeBrowser() may acknowledge browser closure.
    const deadline = !browser ? setTimeout(() => process.exit(143), 1000) : undefined
    const finish = () => {
      clearTimeout(deadline)
      process.exit(143)
    }
    void closeBrowser().then(finish, finish)
  })
}

// The supervisor can defer an early stop until this handler is installed.
// Its private pipe is the only source of this readiness signal.
reportBrowserState('stop-ready')

BeforeAll(async function () {
  if (stopping) throw new Error('Managed browser launch was stopped before startup.')
  setDefaultTimeout(60000)
  const browserName = (process.env.BROWSER as BrowserName) || 'chromium'
  reportBrowserState('launch-intent')
  launchPromise = (async () => {
    switch (browserName) {
      case 'chromium':
        return chromium.launch({ headless: process.env.HEADLESS === 'true', handleSIGTERM: false })
      case 'firefox':
        return firefox.launch({ headless: process.env.HEADLESS === 'true', handleSIGTERM: false })
      case 'webkit':
        return webkit.launch({ headless: process.env.HEADLESS === 'true', handleSIGTERM: false })
      default:
        throw new Error(`Invalid browser name: ${browserName}`)
    }
  })()
  browser = await launchPromise
})

Before(async function (this: CustomWorld, scenario) {
  this.clearVars()
  this.clearBrowserRuntimeIssues()
  if (policies) {
    const tags = scenario.pickle.tags.filter(tag => tag.name.startsWith('@tc_'))
    const policy = tags.length === 1 ? policies.get(tags[0]!.name) : undefined
    if (
      !policy ||
      (process.env.BROWSER || 'chromium') !== 'chromium' ||
      process.env.APPRAISE_ENV_PASSWORD ||
      process.env.APPRAISE_ENV_USERNAME ||
      new URL(process.env.APPRAISE_BASE_URL!).origin !== policy.origin ||
      scenario.pickle.steps.length !== policy.operations.length
    )
      throw new Error('Run does not match the approved anonymous scope.')
    this.context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      locale: 'en-US',
    })
    this.page = await this.context.newPage()
    caseIds.set(this, policy.caseId)
    verified.set(this, await guardVerifiedRun(this.page, policy))
    return
  }
  this.context = await browser.newContext()
  this.traceStarted = await startRuntimeTrace(this.context)
  this.page = await this.context.newPage()
  this.page.on('console', message => {
    if (message.type() === 'error')
      this.recordBrowserRuntimeIssue({ source: 'console', message: message.text(), url: message.location().url })
  })
  this.page.on('pageerror', error => {
    this.recordBrowserRuntimeIssue({ source: 'page', message: error.message })
  })
  this.page.on('requestfailed', request => {
    this.recordBrowserRuntimeIssue({
      source: 'network',
      message: request.failure()?.errorText ?? 'Request failed',
      url: request.url(),
    })
  })
  this.page.on('response', response => {
    if (response.status() >= 400)
      this.recordBrowserRuntimeIssue({
        source: 'network',
        message: `HTTP ${response.status()} ${response.statusText()}`,
        url: response.url(),
      })
  })
})

BeforeStep(async function (this: CustomWorld, result) {
  if (!policies) return
  const guard = verified.get(this)
  if (!guard) throw new Error('The verified run policy was not installed.')
  await guard.before(result.pickle.steps.findIndex(step => step.id === result.pickleStep.id))
})

AfterStep(async function (this: CustomWorld, result) {
  const status = result.result?.status
  if (policies && status === 'PASSED') {
    const stepIndex = result.pickle.steps.findIndex(step => step.id === result.pickleStep.id)
    const matched = await verified.get(this)!.after(stepIndex)
    const policy = policies.get('@tc_' + caseIds.get(this))
    if (matched === 'heading' && policy?.headingScenarioRevisionId) {
      try {
        await this.attach(
          JSON.stringify({
            version: 1,
            caseId: policy.caseId,
            scenarioRevisionId: policy.headingScenarioRevisionId,
            stepIndex,
            role: 'heading',
            region: 'main',
            approvedTextMatched: true,
          }),
          VERIFIED_HEADING_ATTACHMENT_MEDIA_TYPE,
        )
      } catch {
        // Missing evidence must not turn a passed browser assertion into a failure.
      }
    }
    if (matched === 'link' && policy?.linkScenarioRevisionId) {
      try {
        await this.attach(
          JSON.stringify({
            version: 1,
            caseId: policy.caseId,
            scenarioRevisionId: policy.linkScenarioRevisionId,
            stepIndex,
            role: 'link',
            region: 'main',
            approvedTextMatched: true,
            activated: false,
          }),
          VERIFIED_LINK_ATTACHMENT_MEDIA_TYPE,
        )
      } catch {
        // Missing evidence must not turn a passed browser assertion into a failure.
      }
    }
  }
  if (status === 'FAILED') {
    currentScenarioStatus = 'failed'

    if (!policies && !process.env.APPRAISE_ENV_PASSWORD && result.pickleStep?.text) {
      try {
        const screenshotDir = getAutomationScreenshotDir()
        await fs.mkdir(screenshotDir, { recursive: true })

        const screenshotPath = `${screenshotDir}/${crypto.randomUUID()}.png`
        await this.page.screenshot({ path: screenshotPath, fullPage: true })
        await this.attach(
          JSON.stringify({ screenshotPath: toProjectRelativePath(screenshotPath) }),
          SCREENSHOT_ATTACHMENT_MEDIA_TYPE,
        )
      } catch (error) {
        console.warn(
          `[CucumberRuntime] Failed to capture screenshot for step "${result.pickleStep.text}": ${error instanceof Error ? error.message : 'Unknown error'}`,
        )
      }
    }
  } else if (status === 'SKIPPED' && currentScenarioStatus !== 'failed') {
    currentScenarioStatus = 'skipped'
  } else if (status === 'PASSED' && currentScenarioStatus === 'unknown') {
    currentScenarioStatus = 'passed'
  }
})

After(async function (this: CustomWorld, scenario) {
  const tracePath = await stopRuntimeTrace({
    context: this.context,
    traceStarted: this.traceStarted,
    failed: scenario.result?.status === 'FAILED',
    createTracePath: async () => {
      const traceDir = getAutomationTraceDir()
      await fs.mkdir(traceDir, { recursive: true })
      return `${traceDir}/${crypto.randomUUID()}.zip`
    },
  })
  const relativeTracePath = tracePath ? toProjectRelativePath(tracePath) : undefined

  const report = (status: string) =>
    process.stdout.write(
      JSON.stringify({
        event: 'scenario::end',
        data: {
          featureName: policies ? 'Verified Journey' : scenario.gherkinDocument?.feature?.name,
          scenarioName: policies ? (caseIds.get(this) ?? 'unknown') : scenario.pickle.name,
          scenarioTags: scenario.pickle.tags?.map(tag => tag.name) ?? [],
          status,
          tracePath: relativeTracePath,
        },
      }) + '\n',
    )
  if (!policies) report(currentScenarioStatus)
  const blockedEvent = this.humanVerificationRequiredEvent()

  currentScenarioStatus = 'unknown'

  try {
    await this.page?.close()
    await this.context?.close()
    if (policies && scenario.result?.status === 'PASSED') verified.get(this)!.complete()
  } catch (error) {
    if (!policies) throw error
    report('failed')
    throw new Error('The verified browser session could not be finalized.')
  }
  if (policies) report(scenario.result?.status.toLowerCase() ?? 'unknown')
  // Emit only after the scenario-owned browser resources are closed. The
  // coordinator may terminate parallel managed execution as soon as it sees
  // this terminal automation-boundary event.
  if (blockedEvent) process.stdout.write(JSON.stringify(blockedEvent) + '\n')
})

AfterAll(async function () {
  await closeBrowser()
})
