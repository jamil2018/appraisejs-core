import { assertReviewedDownloadPlan, reviewedDownloadRuntime } from './native-reviewed-download'
import {
  prepareNativeFlow,
  renderNativeFlow,
  nativeFlowInputSource,
  nativeScenarioFlowSchema,
  nativeVisualGroupsSchema,
  type NativeScenarioFlow,
  type NativeVisualGroups,
} from './native-scenario-flow'
import { isPassiveNativeJourneyOperation, isSingleClickPermissionJourney } from './journey-passive-operations'
import {
  nativeApiClientManifest,
  validateNativeApiClientCases,
  nativeApiClientResourceListSchema,
} from './native-api-client-contract'
import { nativeApiClientRuntimeSource } from './native-api-client-runtime'
import { isNativeApiNetworkOperation } from './native-api-network-contracts'
import {
  seleniumApiNetworkOperations,
  seleniumApiNetworkMockIds,
  seleniumApiNetworkSource,
} from './selenium-api-network'
import { createHash } from 'node:crypto'
import {
  advancedArtifactDependencyVersions,
  assertAdvancedArtifactPairs,
  advancedArtifactOperations,
} from './advanced-artifact-contracts'
import { advancedArtifactFiles, mergeAdvancedArtifactLock } from './advanced-artifact-bundle'
import { seleniumAdvancedArtifactOperations, seleniumAdvancedArtifactSource } from './selenium-advanced-artifacts'
import { z } from 'zod'
import {
  type NativeSessionResource,
  nativeSessionResourceListSchema,
  validateNativeSessionCases,
  isNativeSessionOperation,
} from './native-session-contract'
import { prepareSeleniumSessionArtifact } from './selenium-session-artifact'
import {
  seleniumArtifactOperations,
  seleniumArtifactSource,
  seleniumArtifactOperationIds,
  seleniumDownloadOperationIds,
  seleniumFixtureSchema,
  seleniumFixtureUploadId,
} from './selenium-artifact-staging'
import {
  seleniumCredentialOperationId,
  seleniumCredentialOperations,
  seleniumCredentialSource,
  seleniumCredentialReporter,
  isSeleniumCredentialPlan,
  seleniumCredentialSubmissionPath,
} from './selenium-credential'
import {
  seleniumStructuredLocatorId,
  seleniumStructuredPageId,
  seleniumStructuredOperations,
  prepareSeleniumStructuredOperation,
  seleniumStructuredActionSource,
} from './selenium-structured'
import { seleniumNetworkIdleSource } from './selenium-network-idle'
import { seleniumManagedPolicySource } from './selenium-managed-policy'
import { seleniumMutationActivationSource } from './selenium-mutation-activation'
import { seleniumOwnedHttpsSource } from './selenium-owned-https'
import { seleniumDirectHttpsSource } from './selenium-direct-https'
import { directSessionSource } from './direct-session'
import { seleniumStockSelector, seleniumSelectorSource, parseSeleniumNativeLocator } from './selenium-selector'
import seleniumPackageLock from './selenium-lock.json' with { type: 'json' }
import playwrightFakerPackageLock from './playwright-faker-package-lock.json' with { type: 'json' }
import seleniumCustomPackageLock from './selenium-custom-lock.json' with { type: 'json' }
import {
  prepareSeleniumReviewedExtension,
  reviewedExtensionSchema,
  seleniumCustomActionRuntime,
  seleniumExtensionKey,
  seleniumReviewedInputs,
  type SeleniumReviewedExtension,
} from './selenium-custom-action'
import { seleniumNativeReporter } from './selenium-result'
import { seleniumLifecycleSource } from './selenium-lifecycle'
import { extendedSeleniumOperations, extendedSeleniumActionSource } from './selenium-actions-extended'
import {
  statefulSeleniumOperations,
  statefulSeleniumActionSource,
  seleniumBidiOperationIds,
  seleniumRandomOperations,
  seleniumGeneratedPasswordId,
} from './selenium-stateful'
import {
  diagnosticSeleniumOperations,
  diagnosticSeleniumActionSource,
  seleniumDiagnosticBidiIds,
} from './selenium-diagnostics'

type Input = string | number | boolean | string[]
type ActionReference = { id: string; version: string; definitionHash: string }
type Step = {
  stepId: string
  operationId: string
  version: '1'
  reviewedExtension?: boolean
  locatorMode?: 'strict' | 'journey'
  inputs: Record<string, Input>
  action: ActionReference
}
type Case = {
  caseId: string
  scenarioRevisionId: string
  title: string
  steps: Step[]
  flow?: NativeScenarioFlow
  visualGroups?: NativeVisualGroups
  sessions?: NativeSessionResource[]
  apiClients?: z.infer<typeof nativeApiClientResourceListSchema>
}
type File = { path: string; source: string }

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const reference = z.object({ id, version: id, definitionHash: z.string().regex(/^(?:sha256:)?[0-9a-f]{64}$/) }).strict()
const input = z.union([z.string(), z.number().finite(), z.boolean(), z.array(z.string())])
const step = z
  .object({
    stepId: id,
    operationId: id,
    version: z.literal('1'),
    reviewedExtension: z.boolean().optional(),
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
    sessions: nativeSessionResourceListSchema.optional(),
    apiClients: nativeApiClientResourceListSchema.optional(),
    steps: z.array(step).min(1).max(128),
    flow: nativeScenarioFlowSchema.optional(),
    visualGroups: nativeVisualGroupsSchema.optional(),
  })
  .strict()
const plan = z
  .object({
    cases: z.array(testCase).min(1).max(256),
    changesData: z.boolean().optional(),
    permissionMode: z.literal('per-request-v1').optional(),
    credentialSubmissionPath: seleniumCredentialSubmissionPath.optional(),
    reviewedExtensions: z.array(reviewedExtensionSchema).max(256).optional(),
    fixtures: z.array(seleniumFixtureSchema).max(16).optional(),
  })
  .strict()

const text = z.string().max(2000)
// The first slice deliberately excludes Playwright's custom selector syntax. Native engine selection
// must not reinterpret saved locators: admit simple reviewed CSS and reject everything else.
const selector = seleniumStockSelector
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
  [
    ...Object.values(operations),
    ...extendedSeleniumOperations,
    ...statefulSeleniumOperations,
    ...diagnosticSeleniumOperations,
    ...seleniumArtifactOperations,
    ...seleniumAdvancedArtifactOperations,
    ...seleniumCredentialOperations,
    ...seleniumStructuredOperations,
    ...seleniumApiNetworkOperations,
  ].map(entry => [entry[0], entry]),
)
export const seleniumAllOperationIds = [...byId.keys()].sort()
export const seleniumSupportedOperationIds = seleniumAllOperationIds.filter(
  id => !Object.hasOwn(advancedArtifactOperations, id) && !isNativeApiNetworkOperation(id),
)
export const isNativeSeleniumMutating = (id: string) => isNativeSessionOperation(id) || byId.get(id)?.[3] === true
const actions = `// Reviewed reusable Selenium WebDriver functions. No Cucumber or Playwright.
const { By } = require('selenium-webdriver')
const assert = require('node:assert/strict')
const {setTimeout: sleep} = require('node:timers/promises')
${seleniumSelectorSource}

async function one(driver, selector) {
  return driver.wait(async () => {
    const items = await findNativeElements(driver,selector)
    if (items.length > 1) throw new Error('Reviewed selector resolved to multiple elements')
    return items[0] || false
  }, 5000, 'Reviewed selector did not resolve to one element')
}
async function navigate({driver, baseURL,policy}) { await policy.navigate(driver,baseURL) }
async function goToPath({driver, baseURL,policy}, {url}) {
  const target = new URL(url, baseURL)
  if (target.origin !== new URL(baseURL).origin) throw new Error('Path must remain on the selected deployment')
  await policy.navigate(driver,target.href)
}
async function reload(context) {
  const {driver,policy}=context
  if(process.env.APPRAISE_NATIVE_POLICY!=='1')return driver.navigate().refresh()
  // Avoid a classic ChromeDriver command holding its queue while managed
  // request interception waits for that same session to continue a request.
  const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
  const domain=await BrowsingContext.create(driver),selected=await driver.getWindowHandle()
  let timer
  try{await Promise.race([domain.reload({context:selected,wait:'complete'}),
    new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Managed native reload timed out')),15000)})])}
  finally{clearTimeout(timer)}
  await policy.check()
}
async function assertTitle({driver}, {expected}) {
  // WebDriver click resolves before a form submission/navigation necessarily replaces
  // the document. Match the native test assertion's bounded eventual semantics.
  const deadline = Date.now() + 5000
  let observed = await driver.getTitle()
  while (observed !== expected && Date.now() < deadline) {
    await sleep(50)
    observed = await driver.getTitle()
  }
  assert.equal(observed, expected)
}
async function assertFullUrl({driver}, {expected}) { assert.equal(await driver.getCurrentUrl(), expected) }
async function assertUrlContains({driver,policy}, {expected}) {
  const observed = await policy.currentUrl(driver)
  assert.ok(observed.includes(expected), 'URL did not include expected value')
}
async function assertTextContains({driver,signal}, {target, text}) {
  // Match checkText's bounded substring assertion. Resolve the unique target on each
  // poll so an empty receipt can be populated or replaced without replaying its click.
  let observed
  try {
    await driver.wait(async () => {
      observed = undefined
      signal?.throwIfAborted()
      const element = await optionalUnique(driver, target)
      if (!element) return false
      observed = await element.getProperty('textContent')
      return observed.includes(text)
    }, 5000, 'Reviewed selector did not resolve to one element')
  } catch (error) {
    // Missing or ambiguous targets and driver failures remain execution errors.
    if (error.name !== 'TimeoutError' || typeof observed !== 'string') throw error
    assert.fail('Expected ' + JSON.stringify(text) + '; observed ' + JSON.stringify(observed))
  }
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
async function waitMilliseconds({signal}, {timeout}) { await sleep(timeout,undefined,{signal}) }
async function waitSeconds({signal}, {duration}) { await sleep(duration*1000,undefined,{signal}) }
async function click(context, {target}) {
  const {driver,policy}=context
  if(policy.permissionMode==='per-request-v1')return nativeBidiClickTarget(context,target,await driver.getWindowHandle(),true)
  await (await one(driver, target)).click()
}
async function clear({driver}, {elementName}) { await (await one(driver, elementName)).clear() }
async function fill({driver}, {target, value}) {
  const element = await one(driver, target)
  await element.clear()
  if (value !== '') await element.sendKeys(value)
}
module.exports = { navigate, goToPath, reload, assertTitle, assertFullUrl, assertUrlContains,
  assertTextContains, assertTextContainment, assertTextEquality, assertValue, waitMilliseconds, waitSeconds, click, clear, fill }
`

const generatedSecretProtectionSource = `
const generatedSecretSafeMessage='Secret-protected native action or runner error.'
const generatedSecretMark=Symbol('generated-secret-safe')
function generatedSecretStepError(stepId,cancelled){
 const error=new Error('Step '+stepId+' failed: '+(cancelled?'Secret-protected native execution cancelled.':generatedSecretSafeMessage))
 error[generatedSecretMark]=true
 return error
}
function safeGeneratedSecretTerminal(error){return new Error(error?.[generatedSecretMark]===true?error.message:generatedSecretSafeMessage)}
function generatedSecretPreflight(){
 if(process.env.SELENIUM_REMOTE_URL||!process.env.CHROME_BIN||!process.env.CHROMEDRIVER_PATH||
 ['NODE_OPTIONS','DEBUG','NODE_DEBUG','SELENIUM_DEBUG','CHROMEDRIVER_VERBOSE','CHROME_LOG_FILE'].some(name=>process.env[name])||
 process.execArgv.some(arg=>/^(?:--inspect(?:-brk)?|--cpu-prof|--heap-prof|--report-on-fatalerror|--report-uncaught-exception|--report-on-signal|--trace-events-enabled)(?:=|$)/.test(arg)))
 throw Error(generatedSecretSafeMessage)
 const {logging}=require('selenium-webdriver')
 logging.getLogger('').setLevel(logging.Level.OFF)
}
function generatedSecretChildEnvironment(){
 return Object.fromEntries(['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL'].flatMap(name=>process.env[name]===undefined?[]:[[name,process.env[name]]]))
}
Object.assign(module.exports,{generatedSecretSafeMessage,generatedSecretStepError,safeGeneratedSecretTerminal,generatedSecretPreflight,generatedSecretChildEnvironment})
`
const format = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const literal = (value: unknown) => JSON.stringify(value)
const sha = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex')

/** Build native test files once for the reviewed scenario. Consumers copy and hash these exact bytes. */
export function prepareSeleniumArtifact(value: {
  cases: Case[]
  changesData?: boolean
  permissionMode?: 'per-request-v1'
  credentialSubmissionPath?: string
  reviewedExtensions?: SeleniumReviewedExtension[]
  fixtures?: Array<{ name: string; sha256: string; base64: string }>
}) {
  const {
    cases,
    changesData = false,
    reviewedExtensions = [],
    permissionMode,
    credentialSubmissionPath,
    fixtures = [],
  } = plan.parse(value)
  const reviewedDownloads = assertReviewedDownloadPlan(cases)
  if (reviewedDownloads && (permissionMode || credentialSubmissionPath || reviewedExtensions.length))
    throw Error('Reviewed file assertions do not admit managed permission, credential, or custom executable source.')
  if (validateNativeSessionCases(cases)) {
    if (
      permissionMode ||
      credentialSubmissionPath ||
      reviewedExtensions.length ||
      fixtures.length ||
      cases.some(c => c.visualGroups?.length || c.apiClients?.length)
    )
      throw Error('Native session resources do not admit managed Journey permission or custom code.')
    return prepareSeleniumSessionArtifact(
      cases,
      changesData,
      actions +
        extendedSeleniumActionSource +
        statefulSeleniumActionSource +
        diagnosticSeleniumActionSource +
        seleniumArtifactSource,
      s => {
        const entry = byId.get(s.operationId)
        if (!entry) throw Error('Unsupported native session stock Action: ' + s.stepId)
        const inputs = entry[1].parse(s.inputs)
        if (
          entry[3] &&
          Object.entries(inputs as Record<string, unknown>).some(
            ([key, v]) =>
              ['target', 'elementName', 'fieldName', 'sourceName', 'targetName', 'frameName'].includes(key) &&
              typeof v === 'string' &&
              parseSeleniumNativeLocator(v)?.kind === 'rendered-text',
          )
        )
          throw Error('Native rendered-text locators are only qualified for read-only result operations')
        return { name: entry[2], inputs }
      },
    )
  }
  const usedFixtureNames = new Set<string>()
  const names = new Set<string>()
  let fixtureBytes = 0
  for (const f of fixtures) {
    const key = f.name.toLowerCase()
    const bytes = Buffer.from(f.base64, 'base64')
    if (
      names.has(key) ||
      bytes.toString('base64') !== f.base64 ||
      bytes.length > 1024 * 1024 ||
      'sha256:' + createHash('sha256').update(bytes).digest('hex') !== f.sha256
    )
      throw Error('Invalid or duplicate reviewed fixture binding')
    names.add(key)
    fixtureBytes += bytes.length
  }
  if (fixtureBytes > 4 * 1024 * 1024) throw Error('Reviewed fixture byte limit exceeded')
  const fixtureReferences = new Map(fixtures.map(f => ['fixture:' + f.name + ':' + f.sha256, f]))
  const includesAdvanced = cases.some(c => c.steps.some(s => Object.hasOwn(advancedArtifactOperations, s.operationId)))
  for (const c of cases) assertAdvancedArtifactPairs(c.steps)
  if (
    includesAdvanced &&
    (reviewedExtensions.length ||
      cases.some(c =>
        c.steps.some(
          s =>
            s.operationId === seleniumGeneratedPasswordId ||
            s.operationId === seleniumCredentialOperationId ||
            s.reviewedExtension,
        ),
      ))
  )
    throw Error('Advanced artifact audit cannot mix sensitive or reviewed custom code.')
  const generatedSecretProtected = cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && s.operationId === seleniumGeneratedPasswordId),
  )
  if (
    generatedSecretProtected &&
    (reviewedExtensions.length ||
      fixtures.length ||
      cases.some(c =>
        c.steps.some(
          s =>
            seleniumArtifactOperationIds.has(s.operationId) ||
            s.operationId === seleniumCredentialOperationId ||
            ([seleniumStructuredLocatorId, seleniumStructuredPageId].includes(s.operationId) &&
              ['screenshot', 'setInputFiles'].includes(String(s.inputs.operation))),
        ),
      ))
  )
    throw Error(
      'Generated password artifacts cannot mix reviewed custom code, screenshots, stored-file Actions or configured credentials',
    )

  if (permissionMode && cases.some(c => !!c.flow))
    throw Error('Executable native flow cannot use managed request permission.')
  if (
    permissionMode &&
    !credentialSubmissionPath &&
    (!changesData ||
      reviewedExtensions.length ||
      cases.length !== 1 ||
      !isSingleClickPermissionJourney(cases[0].steps.map(s => s.operationId)))
  )
    throw Error('Native Selenium permission preparation requires one exact Journey activation.')
  const apiClientProtected = validateNativeApiClientCases(cases)
  if (apiClientProtected && !changesData) throw Error('Credential-bound API requires explicit changes approval.')
  const includesApiNetwork = cases.some(c =>
    c.steps.some(step => !step.reviewedExtension && isNativeApiNetworkOperation(step.operationId)),
  )
  if (
    includesApiNetwork &&
    (permissionMode ||
      reviewedExtensions.length ||
      cases.some(c =>
        c.steps.some(
          s =>
            s.reviewedExtension ||
            s.locatorMode === 'journey' ||
            s.operationId === seleniumCredentialOperationId ||
            s.operationId === 'browser.random.data.generate.random.password.and.save.in.variable',
        ),
      ))
  )
    throw Error(
      'Advanced native API and browser mocks require anonymous independent source, without reviewed extensions.',
    )
  const credentialProtected = cases.some(c => c.steps.some(s => s.operationId === seleniumCredentialOperationId))
  const redacted = credentialProtected || generatedSecretProtected
  const usesFaker = cases.some(c => c.steps.some(s => seleniumRandomOperations.some(([id]) => id === s.operationId)))
  const baseLock = reviewedExtensions.length ? seleniumCustomPackageLock : seleniumPackageLock
  const selectedLock = usesFaker
    ? {
        ...baseLock,
        packages: {
          ...baseLock.packages,
          '': {
            ...baseLock.packages[''],
            devDependencies: { ...baseLock.packages[''].devDependencies, '@faker-js/faker': '10.5.0' },
          },
          'node_modules/@faker-js/faker': {
            ...playwrightFakerPackageLock.packages['node_modules/@faker-js/faker'],
            dev: true,
          },
        },
      }
    : baseLock

  if (
    credentialProtected &&
    (!changesData ||
      (credentialSubmissionPath ? permissionMode !== 'per-request-v1' : !!permissionMode) ||
      reviewedExtensions.length ||
      cases.length !== 1 ||
      !isSeleniumCredentialPlan(cases[0].steps, !!credentialSubmissionPath))
  )
    throw Error('Native Selenium credential-protected plan requires one isolated DOM credential scenario.')
  if (credentialSubmissionPath && !credentialProtected)
    throw Error('Explicit native credential submission requires credential Actions.')
  const extensions = reviewedExtensions.map(prepareSeleniumReviewedExtension)
  const byAction = new Map(extensions.map(ext => [seleniumExtensionKey(ext.extension.action), ext]))
  if (byAction.size !== extensions.length) throw new Error('Duplicate reviewed Selenium Action')
  const usedExtensions = new Set<string>()
  const extensionFiles = new Map<string, string>()
  for (const ext of extensions)
    for (const file of ext.files) {
      if (extensionFiles.has(file.path) && extensionFiles.get(file.path) !== file.source)
        throw new Error('Reviewed Selenium Action artifact collision')
      extensionFiles.set(file.path, file.source)
    }
  if (new Set(cases.map(c => c.caseId)).size !== cases.length) throw new Error('Duplicate case ID')
  const files: File[] = [
    {
      path: 'actions.cjs',
      source:
        actions +
        extendedSeleniumActionSource +
        statefulSeleniumActionSource +
        diagnosticSeleniumActionSource +
        seleniumArtifactSource +
        (includesAdvanced ? seleniumAdvancedArtifactSource : '') +
        seleniumStructuredActionSource +
        seleniumNetworkIdleSource +
        (generatedSecretProtected ? generatedSecretProtectionSource : '') +
        (credentialProtected ? seleniumCredentialSource : '') +
        (extensions.length ? seleniumCustomActionRuntime : '') +
        (apiClientProtected
          ? "\nconst apiClientResourceModule=require('./native-api-client-runtime.cjs')\nObject.assign(module.exports,{assertApiClientRuntime:apiClientResourceModule.assertSeleniumRuntime,apiClientChildEnvironment:apiClientResourceModule.childEnvironment,configureNativeApiClientCase:apiClientResourceModule.configureCase,apiClientStepError:apiClientResourceModule.stepError,safeApiClientTerminal:apiClientResourceModule.terminalError})\n"
          : '') +
        (includesApiNetwork ? seleniumApiNetworkSource : ''),
    },
    {
      path: 'reporter.cjs',
      source:
        credentialProtected || apiClientProtected
          ? seleniumCredentialReporter
          : generatedSecretProtected
            ? seleniumCredentialReporter.replaceAll('Credential-protected native', 'Secret-protected native')
            : seleniumNativeReporter,
    },
    ...(fixtures.length
      ? [{ path: 'native-fixtures.json', source: format([...fixtures].sort((a, b) => a.name.localeCompare(b.name))) }]
      : []),
    ...(apiClientProtected
      ? [
          { path: 'native-api-client-manifest.json', source: JSON.stringify(nativeApiClientManifest(cases)) + '\n' },
          { path: 'native-api-client-runtime.cjs', source: nativeApiClientRuntimeSource },
        ]
      : []),
    { path: 'lifecycle.cjs', source: seleniumLifecycleSource },
    { path: 'managed-policy.cjs', source: seleniumManagedPolicySource },
    { path: 'mutation-activation.cjs', source: seleniumMutationActivationSource },
    { path: 'owned-https.cjs', source: seleniumOwnedHttpsSource },
    { path: 'direct-https.cjs', source: seleniumDirectHttpsSource },
    { path: 'direct-session.cjs', source: directSessionSource },
    {
      path: 'package.json',
      source: format({
        name: 'appraise-selenium-native',
        version: '1.0.0',
        private: true,
        type: 'commonjs',
        engines: { node: includesAdvanced ? '>=22.13.0' : '>=22' },
        scripts: { test: 'node --test --test-concurrency=1 --test-reporter=./reporter.cjs tests/*.test.cjs' },
        devDependencies: {
          'selenium-webdriver': '4.55.0',
          ...(extensions.length && { '@types/selenium-webdriver': '4.35.7' }),
          ...(usesFaker && { '@faker-js/faker': '10.5.0' }),
          ...(includesAdvanced ? advancedArtifactDependencyVersions : {}),
        },
      }),
    },
    {
      path: 'package-lock.json',
      source: format(includesAdvanced ? mergeAdvancedArtifactLock(selectedLock) : selectedLock),
    },
    ...(includesAdvanced ? advancedArtifactFiles : []),
    ...Array.from(extensionFiles, ([path, source]) => ({ path, source })),
  ]
  let mutates = false
  const stepMappings: Array<{ caseId: string; scenarioRevisionId: string; stepId: string; action: ActionReference }> =
    []
  const specs = cases.map(original => {
    const preparedFlow = prepareNativeFlow(original)
    const c = { ...original, steps: preparedFlow.steps }
    if (new Set(c.steps.map(s => s.stepId)).size !== c.steps.length) throw new Error('Duplicate step ID')
    const lines = c.steps.map((s, index) => {
      if (s.reviewedExtension) {
        if (index === 0) throw new Error('First operation must open deployment')
        if (s.locatorMode === 'journey' || s.operationId !== s.action.id)
          throw new Error('Unsupported or mismatched reviewed Selenium Action step')
        const key = seleniumExtensionKey(s.action)
        const reviewed = byAction.get(key)
        if (!reviewed) throw new Error('Exact reviewed Selenium Action binding required')
        const inputs = seleniumReviewedInputs(reviewed.extension, s.inputs)
        const bindings = Object.fromEntries(
          reviewed.extension.definition.inputs
            .filter(input => input.type === 'locator' && Object.hasOwn(inputs, input.name))
            .map(input => {
              const ref = String(inputs[input.name])
              return [ref, reviewed.extension.locatorBindings[ref]]
            }),
        )
        mutates = true
        usedExtensions.add(key)
        stepMappings.push({
          caseId: c.caseId,
          scenarioRevisionId: c.scenarioRevisionId,
          stepId: s.stepId,
          action: s.action,
        })
        return `    // Reviewed Action ${literal(s.action)} artifact ${literal(reviewed.extension.artifactHash)}\n    {const extension=await import(${literal('../' + reviewed.handlerPath)}); await actions.runReviewedAction(extension[${literal(reviewed.extension.exportName)}], JSON.parse(${literal(literal(inputs))}), context, JSON.parse(${literal(literal(bindings))}), cancellation.signal)}\n`
      }
      const entry = byId.get(s.operationId)
      if (!entry) throw new Error('Unsupported Selenium operation: ' + s.operationId)
      if (
        index === 0 &&
        entry[2] !== 'navigate' &&
        entry[2] !== 'goToPath' &&
        !(isNativeApiNetworkOperation(s.operationId) && s.operationId.startsWith('api.request.'))
      )
        throw new Error('First operation must open deployment')
      // Verified passive Journey observations use only native qualified exact
      // structural CSS/rendered-text locators. Every other Journey operation
      // remains gated, rather than silently substituting strict semantics.
      if (
        s.locatorMode === 'journey' &&
        !isPassiveNativeJourneyOperation(s.operationId) &&
        !(permissionMode === 'per-request-v1' && s.operationId === 'browser.mouse.click')
      )
        throw new Error('Journey Selenium operation not qualified: ' + s.operationId)
      const structured = [seleniumStructuredLocatorId, seleniumStructuredPageId].includes(s.operationId)
        ? prepareSeleniumStructuredOperation(s.operationId, s.inputs)
        : undefined
      const inputs = structured?.inputs ?? entry[1].parse(s.inputs)
      for (const reference of structured?.fixtureReferences ?? []) {
        const ref = fixtureReferences.get(reference)
        if (!ref) throw Error('Exact reviewed fixture binding required')
        usedFixtureNames.add(ref.name)
      }
      if (s.operationId === 'browser.visual.compare.baseline') {
        const ref = fixtureReferences.get(String((inputs as Record<string, unknown>).baselineRef))
        if (!ref) throw Error('Exact visual baseline binding required')
        usedFixtureNames.add(ref.name)
      }
      if (Object.hasOwn(advancedArtifactOperations, s.operationId) && s.locatorMode)
        throw Error('Advanced native artifacts require an independent ordinary scenario.')
      if (s.operationId === seleniumFixtureUploadId) {
        const ref = fixtureReferences.get(String((inputs as Record<string, unknown>).filePath))
        if (!ref) throw Error('Exact reviewed fixture binding required')
        usedFixtureNames.add(ref.name)
      }
      if (
        entry[3] &&
        Object.entries(inputs as Record<string, unknown>).some(
          ([key, value]) =>
            ['target', 'elementName', 'fieldName', 'sourceName', 'targetName', 'frameName'].includes(key) &&
            typeof value === 'string' &&
            parseSeleniumNativeLocator(value)?.kind === 'rendered-text',
        )
      )
        throw new Error('Native rendered-text locators are only qualified for read-only result operations')

      mutates ||= entry[3]
      stepMappings.push({
        caseId: c.caseId,
        scenarioRevisionId: c.scenarioRevisionId,
        stepId: s.stepId,
        action: s.action,
      })
      return `    // Action ${literal(s.action)}\n    await actions.${structured?.name ?? entry[2]}(context, ${preparedFlow.dynamicInputSources.has(s.stepId) ? nativeFlowInputSource(inputs as Record<string, unknown>, preparedFlow.dynamicInputSources.get(s.stepId)) : literal(inputs)})\n`
    })
    // Test names carry stable case/step IDs. Failed steps throw naturally and do not run successors.
    const individualCalls = lines.map(
      (line, i) =>
        `    {\n      const started = performance.now()\n      const identity = ${literal({ caseId: c.caseId, stepId: c.steps[i].stepId })}\n      try {\n        actions.beginArtifactStep(context,identity.stepId)\n        context.stepDiagnostic=undefined\n        context.advancedMetrics=undefined\n        await cancellation.step(async () => {\n          await policy.check()\n          await actions.flushDialog(context)\n          const hadPendingDialog = context.pendingDialog !== null\n          await policy.beginStep(identity,${c.steps[i].operationId === 'browser.mouse.click' && !c.steps[i].reviewedExtension},driver,${literal(c.steps[i].operationId)})\n          try {\n${line}            await actions.flushDialog(context,false,hadPendingDialog)\n          } catch(error) { await policy.check(); throw error } finally { await policy.endStep() }\n          await policy.check()\n        })\n        const artifactReceipts=await cancellation.step(()=>actions.verifyArtifactStep(context,identity.stepId))\n        cancellation.check()\n        record({...identity, status:'passed', durationMs:performance.now()-started,...(context.stepDiagnostic&&{diagnostic:context.stepDiagnostic}),...(context.advancedMetrics&&{advancedMetric:context.advancedMetrics})})\n        for(const receipt of artifactReceipts)recordArtifact(receipt)\n      } catch (error) {\n        if(error?.code === 'ERR_ASSERTION') {\n          try { policyReceipt=await cancellation.step(() => policy.finish()) } catch(policyError) { error=policyError }\n        }\n        const message = ${apiClientProtected ? "'Credential-protected native action or runner error.'" : preparedFlow.redactedInputSteps.has(c.steps[i].stepId) ? '"Native observed-value assertion failed."' : redacted ? (generatedSecretProtected ? "cancellation.signal.aborted?'Secret-protected native execution cancelled.':actions.generatedSecretSafeMessage" : "cancellation.signal.aborted?'Credential-protected native execution cancelled.':actions.credentialSafeMessage") : 'String(error?.message ?? error).slice(0,4000)'}\n        record({...identity,status:error?.code === 'ERR_ASSERTION'?'failed':'error',durationMs:performance.now()-started,error:message})\n        ${apiClientProtected ? 'throw actions.apiClientStepError(identity.stepId)' : redacted ? (generatedSecretProtected ? 'throw actions.generatedSecretStepError(identity.stepId,cancellation.signal.aborted)' : 'throw actions.credentialStepError(identity.stepId,cancellation.signal.aborted)') : `throw new Error(${literal('Step ' + c.steps[i].stepId + ' failed')} + ': ' + message${preparedFlow.redactedInputSteps.has(c.steps[i].stepId) ? '' : ', {cause:error}'})`}\n      } finally { actions.endArtifactStep(context) }\n    }\n`,
    )
    const calls =
      preparedFlow.evidence || preparedFlow.visualGroups.size
        ? renderNativeFlow(preparedFlow, individualCalls, 'selenium', undefined, reviewedDownloads)
        : individualCalls.join('')
    return { c, calls }
  })
  if (usedFixtureNames.size !== fixtures.length) throw Error('Unused reviewed fixture binding supplied')
  if (usedExtensions.size !== extensions.length) throw new Error('Unused reviewed Selenium Action supplied')
  if (mutates && !changesData)
    throw new Error('Selenium plan contains a modifying operation; explicit changesData classification required')
  for (const { c, calls } of specs) {
    const observesNetworkIdle = c.steps.some(
      step =>
        (step.operationId === 'browser.synchronization.wait.for.load.state' && step.inputs.state === 'networkidle') ||
        ([seleniumStructuredLocatorId, seleniumStructuredPageId].includes(step.operationId) &&
          (String(step.inputs.argumentsJson).includes('networkidle') ||
            String(step.inputs.optionsJson).includes('networkidle'))),
    )
    const usesApiNetwork = c.steps.some(s => !s.reviewedExtension && isNativeApiNetworkOperation(s.operationId))
    const source = `${reviewedDownloads ? reviewedDownloadRuntime : ''}const { test } = require('node:test')
const { Builder } = require('selenium-webdriver')
const chrome = require('selenium-webdriver/chrome')
const actions = require('../actions.cjs')
const {createBrowserLifecycle,createCancellation,stopOwnedChromeLoading} = require('../lifecycle.cjs')
const {createManagedPolicy} = require('../managed-policy.cjs')

test(${literal(c.caseId + ': ' + c.title)}, {skip: ${mutates && !apiClientProtected ? "process.env.APPRAISE_ALLOW_CHANGES !== 'true'" : 'false'}}, async t => {
  const record = event => t.diagnostic('APPRAISE_SELENIUM_STEP ' + JSON.stringify(event))
  const recordArtifact = receipt => t.diagnostic('APPRAISE_SELENIUM_ARTIFACT '+JSON.stringify(receipt))
  const recordLifecycle = event => t.diagnostic('APPRAISE_SELENIUM_LIFECYCLE ' + JSON.stringify({caseId:${literal(c.caseId)},event}))
  ${apiClientProtected ? 'try { actions.assertApiClientRuntime()' : credentialProtected ? `try { actions.credentialPreflight(${!!credentialSubmissionPath})` : generatedSecretProtected ? 'try { actions.generatedSecretPreflight()' : ''}
  ${credentialProtected ? '' : "if(process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_USERNAME)throw Error('Runtime credentials require a protected native artifact')"}
  ${includesAdvanced ? "if(process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY)throw Error('Managed direct HTTPS does not admit advanced staged artifact Actions.');" : ''}
  ${usesApiNetwork ? 'actions.assertApiNetworkRuntimeScope()' : ''}
  const target = new URL(process.env.APPRAISE_BASE_URL)
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash)
    throw new Error('Invalid deployment target')
  const options = new chrome.Options().addArguments('--headless=new')
  ${observesNetworkIdle || c.steps.some(step => seleniumBidiOperationIds.has(step.operationId) || seleniumDiagnosticBidiIds.has(step.operationId) || seleniumArtifactOperationIds.has(step.operationId) || seleniumApiNetworkMockIds.has(step.operationId) || [seleniumStructuredLocatorId, seleniumStructuredPageId].includes(step.operationId)) ? 'options.enableBidi()' : ''}
  ${c.steps.some(s => ['browser.tabs.frames.dialogs.accept.next.dialog', 'browser.tabs.frames.dialogs.dismiss.next.dialog', 'browser.tabs.frames.dialogs.answer.next.prompt.dialog', 'browser.synchronization.wait.for.dialog'].includes(s.operationId)) ? "options.set('unhandledPromptBehavior','ignore')" : ''}
  if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN)
  const lifecycle = createBrowserLifecycle()
  const cancellation = createCancellation()
  let policy
  let policyReceipt
  let driver
  let context
  let closePromise
  ${usesApiNetwork ? 'let apiCaseCompleted=false' : ''}
  const close = () => {
    if (!driver) return
    closePromise ??= (async () => {
      if (cancellation.signal.aborted) {
        // Unblock an outstanding classic navigation before asking ChromeDriver to quit.
        // Failure to interrupt can never synthesize a browser-close acknowledgement.
        await stopOwnedChromeLoading(driver).catch(() => undefined)
      }
      await driver.quit()
      recordLifecycle('driver-quit-completed')
      await lifecycle.closed()
    })()
    return closePromise
  }
  try {
    cancellation.check()
    policy = await createManagedPolicy(target,options,{caseId:${literal(c.caseId)},signal:cancellation.signal,credentialProtected:${credentialProtected},credentialSubmissionPath:${literal(credentialSubmissionPath ?? null)},reviewedCustom:${c.steps.some(s => s.reviewedExtension === true)}})
    const builder = new Builder().forBrowser('chrome').setChromeOptions(options)
    if (process.env.CHROMEDRIVER_PATH) {
      const service=new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH)
      ${apiClientProtected ? 'service.setEnvironment(actions.apiClientChildEnvironment())' : credentialProtected ? 'service.setEnvironment(actions.credentialChildEnvironment())' : generatedSecretProtected ? 'service.setEnvironment(actions.generatedSecretChildEnvironment())' : "if(process.env.APPRAISE_NATIVE_PERMISSION_MODE||process.env.APPRAISE_NATIVE_LIFECYCLE_TOKEN||process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY){service.setEnvironment(Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('APPRAISE_NATIVE_PERMISSION_')&&!name.startsWith('APPRAISE_NATIVE_HTTPS_')&&!name.startsWith('APPRAISE_NATIVE_DIRECT_HTTPS_')&&name!=='APPRAISE_NATIVE_LIFECYCLE_TOKEN')))}"}
      builder.setChromeService(service)
    }
    cancellation.check()
    await lifecycle.launch()
    recordLifecycle('launch-intent')
    // The launch intent is acknowledged before starting a session. If stop races
    // with the launch, await its actual result and close any created driver.
    driver = await builder.build()
    recordLifecycle('session-created')
    cancellation.check()
    await cancellation.step(() => driver.manage().setTimeouts({pageLoad: 15000, script: 15000, implicit: 0}))
    await cancellation.step(() => policy.attach(driver))
    context = {artifacts:{caseId:${literal(c.caseId)},items:new Map(),bytes:0},driver, baseURL: target.href, signal:cancellation.signal, variables:new Map(),heldKeys:new Set(),pendingDialog:null,policy,fixtures:${fixtures.length ? "require('../native-fixtures.json')" : '[]'}}
    ${apiClientProtected ? 'actions.configureNativeApiClientCase(context,' + literal(c.caseId) + ')' : ''}
    ${c.steps.some(step => seleniumDownloadOperationIds.has(step.operationId)) ? 'await cancellation.step(()=>actions.setupDownloadStaging(context))' : ''}
    ${observesNetworkIdle ? 'await cancellation.step(()=>actions.startNativeNetworkIdle(context))' : ''}
    await cancellation.step(()=>actions.startBrowserDiagnostics(context,${literal({ console: c.steps.some(s => s.operationId === 'browser.assertions.no-console-errors'), network: c.steps.some(s => s.operationId === 'browser.assertions.no-failed-network-requests') })}))
${calls}    await cancellation.step(() => actions.flushDialog(context,true))
    policyReceipt=await cancellation.step(() => policy.finish())
    ${usesApiNetwork ? 'apiCaseCompleted=true' : ''}
  } finally {
    try {
      ${credentialProtected ? 'if(context)context.credentialValues=null;' : generatedSecretProtected ? 'if(context)context.variables.clear();' : ''}
      ${usesApiNetwork ? 'try { if(context)await actions.finishNativeApiNetwork(context,!apiCaseCompleted) } finally { await close() }' : 'await close()'}; if(context)await actions.cleanupArtifactQuarantine(context); cancellation.check(); if(policy)await policy.check()
      if(context)await actions.writeArtifactManifest(context)
      if(policyReceipt)t.diagnostic('APPRAISE_SELENIUM_POLICY '+JSON.stringify({caseId:${literal(c.caseId)},...policyReceipt}))
    } finally { try { if(policy)await policy.close() } finally { cancellation.stop() } }
  }
  ${apiClientProtected ? '} catch(error){throw actions.safeApiClientTerminal(error)}' : credentialProtected ? '} catch(error){throw actions.safeCredentialTerminal(error)}' : generatedSecretProtected ? '} catch(error){throw actions.safeGeneratedSecretTerminal(error)}' : ''}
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
      '--test-concurrency=1',
      '--test-reporter=./reporter.cjs',
      ...files.filter(f => f.path.startsWith('tests/')).map(f => f.path),
    ],
    sourceHash: sha(format(files.map(f => [f.path, sha(f.source)]))),
  }
}
