import {
  prepareNativeFlow,
  renderNativeFlow,
  nativeFlowInputSource,
  type NativeScenarioFlow,
  type NativeVisualGroups,
} from './native-scenario-flow'
import { createHash } from 'node:crypto'
import playwrightPackageLock from './playwright-package-lock.json'
import playwrightFakerPackageLock from './playwright-faker-package-lock.json'
import {
  credentialOperationId,
  credentialFunction,
  credentialGuardSource,
  credentialReporterSource,
  directHttpsReporterSource,
  credentialFixtureSource,
} from './playwright-credential'
import {
  isStructuredPlaywrightOperation,
  prepareStructuredPlaywrightInvocation,
  structuredLocatorId,
  structuredPageId,
} from './playwright-structured'
import { artifactStagingFunctions, artifactStagingSource } from './playwright-artifact-staging'
import {
  diagnosticOperationIds,
  diagnosticSource,
  simpleParityFunctions,
  statefulParityFunctions,
  randomParityFunctions,
} from './playwright-parity'
import { playwrightFixtureSource, playwrightLifecycleSource } from './playwright-lifecycle'
import { playwrightOriginPolicySource } from './playwright-origin-policy'
import { directSessionSource } from './direct-session'
import {
  expandedPlaywrightFunctions,
  validateNativeCatalogInputs,
  type PlaywrightNativeFunction,
} from './playwright-coverage'
import {
  indexReviewedPlaywrightExtensions,
  prepareReviewedPlaywrightInvocation,
  type ReviewedPlaywrightExtension,
} from './playwright-reviewed-extension'
import {
  statefulPlaywrightFunctions,
  validateStatefulPlaywrightInputs,
  playwrightStatefulSource,
} from './playwright-stateful'
import { nativeOperation, nativeContracts } from '@/lib/native-compiler/capabilities'
import { journeyOperation, journeyContract } from '@/lib/native-compiler/journey-steps'
import {
  type NativeSessionResource,
  validateNativeSessionCases,
  isNativeSessionOperation,
} from './native-session-contract'
import { preparePlaywrightSessionArtifact } from './playwright-session-artifact'

export type PlaywrightActionIdentity = { id: string; version: string; definitionHash: string }
export type PlaywrightArtifactStep = {
  stepId: string
  operationId: string
  version: '1'
  inputs: Record<string, string | number | boolean | string[]>
  action: PlaywrightActionIdentity
  locatorMode?: 'strict' | 'journey'
  reviewedExtension?: true
}
export type PlaywrightArtifactCase = {
  caseId: string
  scenarioRevisionId: string
  title: string
  sessions?: NativeSessionResource[]
  steps: PlaywrightArtifactStep[]
  flow?: NativeScenarioFlow
  visualGroups?: NativeVisualGroups
}
export type PlaywrightArtifactInput = {
  cases: PlaywrightArtifactCase[]
  changesData?: boolean
  reviewedExtensions?: ReviewedPlaywrightExtension[]
}

const stringify = (value: unknown) => JSON.stringify(value)
const op = journeyOperation
const native = nativeOperation
const mutating = new Set<string>([op.fill, op.clear, op.click, op.press])

/**
 * User inputs are serialized as JSON literals, never interpolated as executable JS.
 * The function table is deliberately restricted to the qualified, readable native
 * actions below. An unknown handler or incompatible input is a preparation error.
 */
const functions: Record<string, PlaywrightNativeFunction> = {
  ...expandedPlaywrightFunctions,
  ...statefulPlaywrightFunctions,
  ...simpleParityFunctions,
  ...statefulParityFunctions,
  ...artifactStagingFunctions,
  [credentialOperationId]: credentialFunction,
  [native.navigate]: { name: 'openEnvironment', body: 'await page.goto(baseURL)' },
  [native.reload]: { name: 'reloadPage', body: 'await page.reload()' },
  [native.title]: { name: 'checkTitle', body: 'await expect(page).toHaveTitle(input.expected)' },
  [op.goto]: {
    name: 'openPage',
    body: "const target = new URL(input.url, baseURL); if (target.origin !== new URL(baseURL).origin) throw Error('Page path is outside the selected environment.'); await page.goto(target.href)",
  },
  [op.route]: {
    name: 'checkRoute',
    body: 'await expect.poll(() => new URL(page.url()).pathname).toBe(input.route.toLowerCase())',
  },
  [op.fill]: { name: 'fillField', body: 'await page.locator(input.target).fill(input.value)' },
  [op.clear]: { name: 'clearField', body: 'await page.locator(input.elementName).clear()' },
  [op.click]: { name: 'clickElement', body: 'await page.locator(input.target).click()' },
  [op.press]: { name: 'pressKey', body: 'await page.locator(input.elementName).press(input.key)' },
  [op.wait]: { name: 'waitForElement', body: 'await page.locator(input.elementName).waitFor({ state: input.state })' },
  [op.visible]: { name: 'checkVisible', body: 'await expect(page.locator(input.target)).toBeVisible()' },
  [op.text]: {
    name: 'checkText',
    body: "await expect.poll(async () => await page.locator(input.target).textContent() ?? '').toContain(input.text)",
  },
  [op.contains]: {
    name: 'checkContains',
    body: "const read = () => page.locator(input.elementName).textContent(); if (input.shouldContain) await expect.poll(async () => await read() ?? '').toContain(input.elementText); else await expect.poll(async () => { const text = await read() ?? ''; return text !== '' && !text.includes(input.elementText) }).toBe(true)",
  },
  [op.equals]: {
    name: 'checkEquals',
    body: "const read = () => page.locator(input.elementName).textContent(); if (input.shouldEqual) await expect.poll(read).toBe(input.elementText); else await expect.poll(async () => { const text = await read(); return ![null, '', input.elementText].includes(text) }).toBe(true)",
  },
  [op.value]: { name: 'checkValue', body: 'await expect(page.locator(input.target)).toHaveValue(input.value)' },
  [op.enabled]: {
    name: 'checkEnabled',
    body: 'const locator = page.locator(input.elementName); if (input.expected) await expect(locator).toBeEnabled(); else await expect(locator).toBeDisabled()',
  },
  [op.count]: { name: 'checkCount', body: 'await expect(page.locator(input.elementName)).toHaveCount(input.expected)' },
  [op.orderedTexts]: {
    name: 'checkOrderedTexts',
    body: 'await expect.poll(() => page.locator(input.target).allTextContents()).toEqual(input.expectedTexts)',
  },
}

const isStateful = (id: string) =>
  Object.hasOwn(statefulPlaywrightFunctions, id) ||
  Object.hasOwn(statefulParityFunctions, id) ||
  Object.hasOwn(artifactStagingFunctions, id)

export function preparePlaywrightArtifact(input: PlaywrightArtifactInput) {
  if (validateNativeSessionCases(input.cases)) {
    return preparePlaywrightSessionArtifact(input, step => {
      const implementation = functions[step.operationId]
      const contract = journeyContract(step.operationId) ?? nativeContracts.get(step.operationId)
      const expanded =
        Object.hasOwn(expandedPlaywrightFunctions, step.operationId) ||
        Object.hasOwn(simpleParityFunctions, step.operationId)
      if (!implementation || isStateful(step.operationId) || (!contract && !expanded))
        throw Error('Unsupported native session stock Action: ' + step.stepId)
      return {
        implementation,
        inputs: expanded
          ? validateNativeCatalogInputs(step.operationId, step.inputs)
          : contract!.inputs.parse(step.inputs),
      }
    })
  }
  if (!input.cases.length || input.cases.length > 256) throw Error('Expected one to 256 cases.')
  const containsStaging = input.cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && Object.hasOwn(artifactStagingFunctions, s.operationId)),
  )
  if (containsStaging && input.cases.some(c => c.steps.some(s => s.reviewedExtension)))
    throw Error('Native staged artifacts do not admit reviewed custom code in the same artifact.')
  const credentialProtected = input.cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && s.operationId === credentialOperationId),
  )
  if (
    credentialProtected &&
    input.cases.some(c =>
      c.steps.some(s => s.reviewedExtension || Object.hasOwn(artifactStagingFunctions, s.operationId)),
    )
  )
    throw Error('Credential-protected artifacts do not admit reviewed custom code or file/media capture.')
  const reviewedIndex = indexReviewedPlaywrightExtensions(input.reviewedExtensions)
  const structuredFunctions = new Map<string, PlaywrightNativeFunction>()
  const reviewedFunctions = new Map<string, { name: string; body: string; reviewed: true }>()
  const reviewedFiles = new Map<string, { path: string; source: string }>()
  const caseIds = new Set<string>()
  const used = new Set<string>()
  const stepMappings: Array<{
    caseId: string
    scenarioRevisionId: string
    stepId: string
    action: PlaywrightActionIdentity
  }> = []
  const specs: Array<{ path: string; source: string }> = []
  for (const [index, originalCase] of input.cases.entries()) {
    const preparedFlow = prepareNativeFlow(originalCase)
    const testCase = { ...originalCase, steps: preparedFlow.steps }
    if (
      !testCase.caseId ||
      !testCase.scenarioRevisionId ||
      caseIds.has(testCase.caseId) ||
      !testCase.steps.length ||
      testCase.steps.length > 128
    )
      throw Error('Invalid or duplicate case, or unsupported step count.')
    caseIds.add(testCase.caseId)
    if (![native.navigate, op.goto].includes(testCase.steps[0].operationId as typeof native.navigate | typeof op.goto))
      throw Error('The first native step must open the environment.')
    const ids = new Set<string>()
    const calls = testCase.steps.map(step => {
      if (step.version !== '1' || !step.stepId || ids.has(step.stepId))
        throw Error('Unsupported native Playwright step: ' + step.stepId + ' (' + step.operationId + ').')
      if (!step.action?.id || !step.action.version || !step.action.definitionHash)
        throw Error('Missing reviewed Action identity for ' + step.stepId)
      let call: string
      if (step.reviewedExtension) {
        const reviewed = prepareReviewedPlaywrightInvocation(reviewedIndex, step)
        const prior = reviewedFunctions.get(reviewed.name)
        if (prior && prior.body !== reviewed.body) throw Error('Conflicting reviewed extension artifact identity.')
        reviewedFunctions.set(reviewed.name, { name: reviewed.name, body: reviewed.body, reviewed: true })
        for (const file of reviewed.files) {
          const previous = reviewedFiles.get(file.path)
          if (previous && previous.source !== file.source) throw Error('Conflicting reviewed extension bytes.')
          reviewedFiles.set(file.path, file)
        }
        call =
          'await actions.' +
          reviewed.name +
          '(activePage, baseURL, JSON.parse(' +
          stringify(stringify(reviewed.inputs)) +
          '), ' +
          stringify(reviewed.locatorBindings) +
          ')'
      } else if (isStructuredPlaywrightOperation(step.operationId)) {
        if (step.locatorMode === 'strict')
          throw Error('Strict legacy locator mode is unsupported for native structured Actions.')
        const specialized = prepareStructuredPlaywrightInvocation(step.operationId, step.inputs)
        structuredFunctions.set(specialized.implementation.name, specialized.implementation)
        call =
          'await actions.' +
          specialized.implementation.name +
          '(activePage, baseURL, ' +
          stringify(specialized.inputs) +
          ')'
      } else {
        const implementation = functions[step.operationId]
        // The previous strict native projection has a different locator semantic.
        const contract =
          step.locatorMode === 'strict'
            ? undefined
            : (journeyContract(step.operationId) ?? nativeContracts.get(step.operationId))
        const expanded =
          (Object.hasOwn(expandedPlaywrightFunctions, step.operationId) ||
            Object.hasOwn(simpleParityFunctions, step.operationId) ||
            step.operationId === credentialOperationId) &&
          step.locatorMode !== 'strict'
        const stateful = isStateful(step.operationId) && step.locatorMode !== 'strict'
        if (!implementation || (!contract && !expanded && !stateful))
          throw Error('Unsupported native Playwright step: ' + step.stepId + ' (' + step.operationId + ').')
        const validated = stateful
          ? validateStatefulPlaywrightInputs(step.operationId, step.inputs)
          : expanded
            ? validateNativeCatalogInputs(step.operationId, step.inputs)
            : contract!.inputs.parse(step.inputs)
        used.add(step.operationId)
        call =
          (implementation.returnsPage ? 'activePage = ' : '') +
          'await actions.' +
          implementation.name +
          '(activePage, baseURL, ' +
          (preparedFlow.dynamicInputSources.has(step.stepId)
            ? nativeFlowInputSource(validated, preparedFlow.dynamicInputSources.get(step.stepId))
            : stringify(validated)) +
          (stateful
            ? ', state, ' + stringify(step.stepId)
            : step.operationId === credentialOperationId
              ? ', ' + stringify(step.stepId)
              : '') +
          ')'
      }
      ids.add(step.stepId)
      stepMappings.push({
        caseId: testCase.caseId,
        scenarioRevisionId: testCase.scenarioRevisionId,
        stepId: step.stepId,
        action: { ...step.action },
      })
      return `  await test.step(${stringify(step.stepId)}, async () => {
    const permission = beginPermissionAction(activePage,${stringify(testCase.caseId)},${stringify(step.stepId)},${stringify(step.action)})
    try { ${call} }
    catch (error) {
      if (error?.constructor?.name === 'ExpectError' && typeof error.matcherResult?.pass === 'boolean') test.info().annotations.push({ type: 'appraise.assertionFailure', description: ${stringify(step.stepId)} })
      ${preparedFlow.redactedInputSteps.has(step.stepId) ? "throw Error('Native observed-value assertion failed.')" : credentialProtected ? "throw Error('Credential-protected native action or runner error.')" : "if (process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY === 'authorized-request-v1') throw Error('Managed direct HTTPS native action or runner error.'); throw error"}
    } finally { await finishPermissionAction(permission) }
  })`
    })
    const requiresChanges =
      input.changesData ||
      testCase.steps.some(
        step =>
          step.reviewedExtension ||
          isStructuredPlaywrightOperation(step.operationId) ||
          mutating.has(step.operationId) ||
          functions[step.operationId]?.mutates,
      )
    const observesDiagnostics = testCase.steps.some(
      step => !step.reviewedExtension && diagnosticOperationIds.has(step.operationId),
    )
    const usesArtifacts = testCase.steps.some(
      step => !step.reviewedExtension && Object.hasOwn(artifactStagingFunctions, step.operationId),
    )
    const usesState =
      !!preparedFlow.evidence || testCase.steps.some(step => !step.reviewedExtension && isStateful(step.operationId))
    const rendered =
      preparedFlow.evidence || preparedFlow.visualGroups.size
        ? renderNativeFlow(preparedFlow, calls, 'playwright')
        : calls.join('\n')
    specs.push({
      path: `tests/case-${index + 1}.spec.cjs`,
      source: `const { test, beginPermissionAction, finishPermissionAction } = require('../playwright-fixtures.cjs')
const actions = require('../actions.cjs')

test(${stringify(testCase.caseId + ': ' + testCase.title)}, { annotation: { type: 'appraise.caseId', description: ${stringify(testCase.caseId)} } }, async ({ page }) => {
${requiresChanges ? "  test.skip(process.env.APPRAISE_ALLOW_CHANGES !== 'true', 'This test may change the target; set APPRAISE_ALLOW_CHANGES=true.')\n" : ''}${testCase.steps.some(step => step.reviewedExtension) ? "  if (process.env.APPRAISE_NATIVE_POLICY === '1') throw Error('Managed origin policy does not admit reviewed extension browser code.')\n" : ''}${credentialProtected ? '' : '  try {\n'}  const baseURL = actions.environmentURL()
  let activePage = page
${credentialProtected ? '  await actions.assertCredentialRuntime(test.info(),page,baseURL)\n  try {\n' : ''}${
        usesState
          ? '  const state = actions.createActionState(test.info().annotations' +
            (usesArtifacts
              ? (observesDiagnostics ? ', page' : ', undefined') +
                ', (...segments) => test.info().outputPath(...segments)'
              : observesDiagnostics
                ? ', page'
                : '') +
            ')\n  try {\n' +
            rendered
              .split('\n')
              .map(line => '  ' + line)
              .join('\n') +
            '\n  } finally { await actions.finishActionState(state) }'
          : rendered
      }
${credentialProtected ? '  } finally { actions.clearCredentialRuntime(page) }\n' : "  } catch (error) {\n    if (process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY === 'authorized-request-v1') throw Error('Managed direct HTTPS native action or runner error.')\n    throw error\n  }\n"}})
`,
    })
  }
  const definitions = [...used]
    .sort()
    .map(id => ({ ...functions[id], reviewed: false, stateful: isStateful(id) }))
    .concat(
      [...structuredFunctions.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(item => ({ ...item, reviewed: false, stateful: false })),
    )
    .concat([...reviewedFunctions.values()].map(item => ({ ...item, reviewed: true, stateful: false })))
  const includesState = input.cases.some(c => !!c.flow) || definitions.some(item => item.stateful)
  const includesDiagnostics = [...used].some(id => diagnosticOperationIds.has(id))
  const includesArtifacts = [...used].some(id => Object.hasOwn(artifactStagingFunctions, id))
  const includesFaker = [...used].some(id => Object.hasOwn(randomParityFunctions, id))
  const actionsSource = `const { expect } = require('@playwright/test')

function environmentURL() {
  const url = new URL(process.env.APPRAISE_BASE_URL)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw Error('Invalid environment URL.')
  return url.href
}

${includesState ? playwrightStatefulSource : ''}
${includesDiagnostics ? diagnosticSource : ''}
${includesArtifacts ? artifactStagingSource : ''}
${credentialProtected ? credentialGuardSource : ''}
${definitions.map(({ name, body, reviewed, stateful }) => `async function ${name}(page, baseURL, input${reviewed ? ', locatorBindings' : stateful ? ', state, stepId' : name === credentialFunction.name ? ', stepId' : ''}) {\n  ${body}\n}`).join('\n\n')}

module.exports = { environmentURL, ${credentialProtected ? 'assertCredentialRuntime, clearCredentialRuntime, ' : ''}${includesState ? 'createActionState, finishActionState, ' : ''}${definitions.map(({ name }) => name).join(', ')} }
`
  const files = [
    { path: 'actions.cjs', source: actionsSource },
    { path: 'lifecycle.cjs', source: playwrightLifecycleSource },
    { path: 'managed-policy.cjs', source: playwrightOriginPolicySource },
    { path: 'direct-session.cjs', source: directSessionSource },
    { path: 'direct-https-reporter.cjs', source: directHttpsReporterSource },
    ...(credentialProtected ? [{ path: 'credential-reporter.cjs', source: credentialReporterSource }] : []),
    {
      path: 'playwright-fixtures.cjs',
      source: credentialProtected ? credentialFixtureSource(input.cases.length) : playwrightFixtureSource,
    },
    {
      path: 'playwright.config.cjs',
      source: `const { defineConfig } = require('@playwright/test')
const directHttps=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY==='authorized-request-v1'
if(process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY && (!directHttps || ${credentialProtected || containsStaging || input.cases.some(c => c.steps.some(s => s.reviewedExtension)) || Boolean(input.reviewedExtensions?.length)}))
  throw Error('Managed direct HTTPS does not admit credential, custom, or staged artifact source.')
if(directHttps)process.env.PLAYWRIGHT_NO_COPY_PROMPT='1'
${credentialProtected ? "process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'\n" : ''}const nativePermissionWait=process.env.APPRAISE_NATIVE_PERMISSION_MODE==='per-request-v1'?Number(process.env.APPRAISE_NATIVE_PERMISSION_WAIT_MS||2000):0
if(nativePermissionWait!==0&&(!Number.isSafeInteger(nativePermissionWait)||nativePermissionWait<200||nativePermissionWait>600000))
  throw Error('Native permission wait is outside its bounded interval.')
module.exports = defineConfig({ testDir: './tests', workers: 1, retries: 0, timeout: 60000+nativePermissionWait,
  use: { browserName: 'chromium', headless: true, ...(process.env.APPRAISE_NATIVE_POLICY === '1' ? {serviceWorkers:'block'} : {}) ${credentialProtected ? ", trace:'off', screenshot:'off', video:'off'" : ", ...(directHttps?{trace:'off',screenshot:'off',video:'off'}:{})"} },
  reporter: ${credentialProtected ? "[['./credential-reporter.cjs']]" : "directHttps?[['./direct-https-reporter.cjs']]:[['list'], ['json', { outputFile: 'test-results/report.json' }]]"} })
`,
    },
    {
      path: 'package.json',
      source:
        JSON.stringify(
          {
            name: 'appraise-playwright-tests',
            private: true,
            type: 'commonjs',
            scripts: { test: 'playwright test' },
            dependencies: { '@playwright/test': '1.61.1', ...(includesFaker ? { '@faker-js/faker': '10.5.0' } : {}) },
          },
          null,
          2,
        ) + '\n',
    },
    {
      path: 'package-lock.json',
      source: JSON.stringify(includesFaker ? playwrightFakerPackageLock : playwrightPackageLock, null, 2) + '\n',
    },
    ...reviewedFiles.values(),
    ...specs,
  ].sort((a, b) => a.path.localeCompare(b.path))
  const sourceHash = 'sha256:' + createHash('sha256').update(JSON.stringify(files)).digest('hex')
  return { engine: 'playwright' as const, files, stepMappings, entrypoint: ['playwright', 'test'], sourceHash }
}

export const nativePlaywrightOperationIds = Object.freeze(
  [...Object.keys(functions), structuredLocatorId, structuredPageId].sort(),
)
export const isNativePlaywrightMutating = (id: string) =>
  isNativeSessionOperation(id) ||
  mutating.has(id) ||
  functions[id]?.mutates === true ||
  id === structuredLocatorId ||
  id === structuredPageId
