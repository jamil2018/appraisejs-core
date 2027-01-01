import {
  assertReviewedDownloadPlan,
  reviewedDownloadRuntime,
  reviewedDownloadPlaywrightFixture,
} from './native-reviewed-download'
import {
  prepareNativeFlow,
  renderNativeFlow,
  nativeFlowInputSource,
  type NativeScenarioFlow,
  type NativeVisualGroups,
} from './native-scenario-flow'
import { createHash } from 'node:crypto'
import {
  advancedArtifactDependencyVersions,
  assertAdvancedArtifactPairs,
  validateAdvancedArtifactInputs,
  type AdvancedArtifactOperation,
} from './advanced-artifact-contracts'
import { advancedArtifactFiles, mergeAdvancedArtifactLock } from './advanced-artifact-bundle'
import { playwrightAdvancedArtifactFunctions, playwrightAdvancedArtifactSource } from './playwright-advanced-artifacts'
import playwrightPackageLock from './playwright-package-lock.json' with { type: 'json' }
import playwrightFakerPackageLock from './playwright-faker-package-lock.json' with { type: 'json' }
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
import {
  artifactStagingFunctions,
  artifactStagingSource,
  resolveFixtureReference,
  validateFixtureBindings,
  type PlaywrightFixtureBinding,
} from './playwright-artifact-staging'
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
  passwordGenerationId,
  validateStatefulPlaywrightInputs,
  playwrightStatefulSource,
} from './playwright-stateful'
import {
  nativeApiClientManifest,
  validateNativeApiClientCases,
  type NativeApiClientResource,
} from './native-api-client-contract'
import { nativeApiClientRuntimeSource, apiClientPlaywrightFixture } from './native-api-client-runtime'
import { isNativeApiNetworkOperation, validateNativeApiNetworkInputs } from './native-api-network-contracts'
import { playwrightApiNetworkFunctions, playwrightApiNetworkSource } from './playwright-api-network'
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
  apiClients?: NativeApiClientResource[]
  steps: PlaywrightArtifactStep[]
  flow?: NativeScenarioFlow
  visualGroups?: NativeVisualGroups
}
export type PlaywrightArtifactInput = {
  cases: PlaywrightArtifactCase[]
  changesData?: boolean
  reviewedExtensions?: ReviewedPlaywrightExtension[]
  fixtures?: PlaywrightFixtureBinding[]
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
  ...playwrightAdvancedArtifactFunctions,
  ...playwrightApiNetworkFunctions,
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

const isAdvancedArtifact = (id: string): id is AdvancedArtifactOperation =>
  Object.hasOwn(playwrightAdvancedArtifactFunctions, id)
const usesArtifactStaging = (id: string) => Object.hasOwn(artifactStagingFunctions, id) || isAdvancedArtifact(id)
const isStateful = (id: string) =>
  Object.hasOwn(statefulPlaywrightFunctions, id) ||
  Object.hasOwn(statefulParityFunctions, id) ||
  usesArtifactStaging(id) ||
  isNativeApiNetworkOperation(id)

export function preparePlaywrightArtifact(input: PlaywrightArtifactInput) {
  const reviewedDownloads = assertReviewedDownloadPlan(input.cases)
  if (reviewedDownloads && input.reviewedExtensions?.length)
    throw Error('Reviewed file assertions do not admit custom executable source.')
  if (validateNativeSessionCases(input.cases)) {
    if (input.fixtures?.length || input.cases.some(c => c.visualGroups?.length || c.apiClients?.length))
      throw Error('Native sessions cannot mix unqualified fixture or flow resources.')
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
  const fixtures = validateFixtureBindings(input.fixtures)
  const usedFixtures = new Map<string, PlaywrightFixtureBinding>()
  const generatedPasswordProtected = input.cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && s.operationId === passwordGenerationId),
  )
  if (
    generatedPasswordProtected &&
    input.cases.some(c =>
      c.steps.some(
        s =>
          s.reviewedExtension || isStructuredPlaywrightOperation(s.operationId) || usesArtifactStaging(s.operationId),
      ),
    )
  )
    throw Error('Generated password artifacts do not admit custom, structured, or file/media Actions.')
  const apiClientProtected = validateNativeApiClientCases(input.cases)
  if (apiClientProtected && !input.changesData) throw Error('Credential-bound API requires explicit changes approval.')
  const includesApiNetwork = input.cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && isNativeApiNetworkOperation(s.operationId)),
  )
  if (
    includesApiNetwork &&
    input.cases.some(c =>
      c.steps.some(
        s =>
          s.reviewedExtension ||
          s.operationId === credentialOperationId ||
          s.operationId === 'browser.random.data.generate.random.password.and.save.in.variable' ||
          s.locatorMode === 'journey',
      ),
    )
  )
    throw Error(
      'Advanced native API and browser mocks require anonymous independent source, without reviewed extensions.',
    )
  const containsStaging = input.cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && usesArtifactStaging(s.operationId)),
  )
  if (containsStaging && input.cases.some(c => c.steps.some(s => s.reviewedExtension)))
    throw Error('Native staged artifacts do not admit reviewed custom code in the same artifact.')
  const credentialProtected = input.cases.some(c =>
    c.steps.some(s => !s.reviewedExtension && s.operationId === credentialOperationId),
  )
  if (
    credentialProtected &&
    input.cases.some(c => c.steps.some(s => s.reviewedExtension || usesArtifactStaging(s.operationId)))
  )
    throw Error('Credential-protected artifacts do not admit reviewed custom code or file/media capture.')
  const sensitiveProtected = credentialProtected || generatedPasswordProtected || apiClientProtected
  const reviewedIndex = indexReviewedPlaywrightExtensions(input.reviewedExtensions)
  const structuredFunctions = new Map<string, PlaywrightNativeFunction & { stateful: boolean }>()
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
    assertAdvancedArtifactPairs(testCase.steps)
    caseIds.add(testCase.caseId)
    if (
      ![native.navigate, op.goto].includes(testCase.steps[0].operationId as typeof native.navigate | typeof op.goto) &&
      !(
        isNativeApiNetworkOperation(testCase.steps[0].operationId) &&
        testCase.steps[0].operationId.startsWith('api.request.')
      )
    )
      throw Error('The first native step must open the environment.')
    let usesStructuredState = false,
      usesTouch = false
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
        for (const ref of specialized.fixtureRefs) {
          const fixture = resolveFixtureReference(ref, fixtures)
          usedFixtures.set(fixture.name, fixture)
        }
        if (specialized.media && credentialProtected)
          throw Error('Credential protected artifact does not admit structured screenshot.')
        if (specialized.stateful) usesStructuredState = true
        if (specialized.touch) usesTouch = true
        structuredFunctions.set(specialized.implementation.name, {
          ...specialized.implementation,
          stateful: specialized.stateful,
        })
        call =
          'await actions.' +
          specialized.implementation.name +
          '(activePage, baseURL, ' +
          stringify(specialized.inputs) +
          (specialized.stateful ? ', state, ' + stringify(step.stepId) : '') +
          ')'
      } else {
        if (isAdvancedArtifact(step.operationId) && step.locatorMode)
          throw Error('Advanced native artifacts require an independent ordinary scenario.')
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
        const validated = isAdvancedArtifact(step.operationId)
          ? validateAdvancedArtifactInputs(step.operationId, step.inputs)
          : isNativeApiNetworkOperation(step.operationId)
            ? validateNativeApiNetworkInputs(step.operationId, step.inputs)
            : stateful
              ? validateStatefulPlaywrightInputs(step.operationId, step.inputs)
              : expanded
                ? validateNativeCatalogInputs(step.operationId, step.inputs)
                : contract!.inputs.parse(step.inputs)
        if (step.operationId === 'browser.visual.compare.baseline') {
          const fixture = resolveFixtureReference((validated as Record<string, unknown>).baselineRef, fixtures)
          usedFixtures.set(fixture.name, fixture)
        }
        if (step.operationId === 'browser.forms.upload.file') {
          const fixture = resolveFixtureReference((validated as Record<string, unknown>).filePath, fixtures)
          usedFixtures.set(fixture.name, fixture)
        }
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
      if ((error?.constructor?.name === 'ExpectError' && typeof error.matcherResult?.pass === 'boolean') || (${isNativeApiNetworkOperation(step.operationId)} && error?.code==='ERR_ASSERTION')) test.info().annotations.push({ type: 'appraise.assertionFailure', description: ${stringify(step.stepId)} })
      ${preparedFlow.redactedInputSteps.has(step.stepId) ? "throw Error('Native observed-value assertion failed.')" : sensitiveProtected ? "throw Error('Credential-protected native action or runner error.')" : "if (process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY === 'authorized-request-v1') throw Error('Managed direct HTTPS native action or runner error.'); throw error"}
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
    const usesArtifacts = testCase.steps.some(step => !step.reviewedExtension && usesArtifactStaging(step.operationId))
    const usesState =
      !!preparedFlow.evidence ||
      usesStructuredState ||
      testCase.steps.some(step => !step.reviewedExtension && isStateful(step.operationId))
    const usesApiNetwork = testCase.steps.some(
      step => !step.reviewedExtension && isNativeApiNetworkOperation(step.operationId),
    )
    const rendered =
      preparedFlow.evidence || preparedFlow.visualGroups.size
        ? renderNativeFlow(preparedFlow, calls, 'playwright', undefined, reviewedDownloads)
        : calls.join('\n')
    specs.push({
      path: `tests/case-${index + 1}.spec.cjs`,
      source: `const { test, beginPermissionAction, finishPermissionAction } = require('../playwright-fixtures.cjs')
const actions = require('../actions.cjs')
${usesTouch ? 'test.use({hasTouch:true})\n' : ''}
test(${stringify(testCase.caseId + ': ' + testCase.title)}, { annotation: { type: 'appraise.caseId', description: ${stringify(testCase.caseId)} } }, async ({ page }) => {
${requiresChanges ? "  test.skip(process.env.APPRAISE_ALLOW_CHANGES !== 'true', 'This test may change the target; set APPRAISE_ALLOW_CHANGES=true.')\n" : ''}${testCase.steps.some(step => step.reviewedExtension) ? "  if (process.env.APPRAISE_NATIVE_POLICY === '1') throw Error('Managed origin policy does not admit reviewed extension browser code.')\n" : ''}${credentialProtected ? '' : '  try {\n'}  const baseURL = actions.environmentURL()
${usesApiNetwork ? '  actions.assertApiNetworkRuntimeScope()\n' : ''}  let activePage = page
${credentialProtected ? '  await actions.assertCredentialRuntime(test.info(),page,baseURL)\n  try {\n' : generatedPasswordProtected ? '  actions.assertGeneratedPasswordRuntime(test.info())\n' : ''}${
        usesState
          ? '  const state = actions.createActionState(test.info().annotations' +
            (usesArtifacts
              ? (observesDiagnostics ? ', page' : ', undefined') +
                ', (...segments) => test.info().outputPath(...segments)'
              : observesDiagnostics
                ? ', page'
                : '') +
            ')\n' +
            (usesApiNetwork ? '  let apiFailed=false\n' : '') +
            (apiClientProtected
              ? '  actions.assertNativeApiClientReporter(test.info())\n  actions.configureNativeApiClientCase(state,' +
                stringify(testCase.caseId) +
                ')\n'
              : '') +
            '  try {\n' +
            rendered
              .split('\n')
              .map(line => '  ' + line)
              .join('\n') +
            (usesApiNetwork
              ? '\n  } catch(error) {apiFailed=true;throw error} finally { try { await actions.finishNativeApiNetwork(state,apiFailed) } finally { await actions.finishActionState(state) } }'
              : '\n  } finally { await actions.finishActionState(state) }')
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
        .map(item => ({ ...item, reviewed: false })),
    )
    .concat([...reviewedFunctions.values()].map(item => ({ ...item, reviewed: true, stateful: false })))
  const includesState = input.cases.some(c => !!c.flow) || definitions.some(item => item.stateful)
  const includesDiagnostics = [...used].some(id => diagnosticOperationIds.has(id))
  const includesArtifacts = usedFixtures.size > 0 || [...used].some(id => usesArtifactStaging(id))
  const includesAdvanced = [...used].some(isAdvancedArtifact)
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
${includesAdvanced ? playwrightAdvancedArtifactSource : ''}
${credentialProtected ? credentialGuardSource : ''}
${apiClientProtected ? "const apiClientResourceModule=require('./native-api-client-runtime.cjs')\n" : ''}
${includesApiNetwork ? playwrightApiNetworkSource : ''}
${
  generatedPasswordProtected
    ? `function assertGeneratedPasswordRuntime(info){
  const reporters=info.config.reporter
  const expected=require('node:path').resolve(__dirname,'credential-reporter.cjs')
  if(reporters.length!==1||reporters[0][0]!==expected||info.project.use.trace!=='off'||info.project.use.screenshot!=='off'||info.project.use.video!=='off'||process.env.PLAYWRIGHT_NO_COPY_PROMPT!=='1')throw Error('Generated passwords require protected native reporting.')
}`
    : ''
}
${definitions.map(({ name, body, reviewed, stateful }) => `async function ${name}(page, baseURL, input${reviewed ? ', locatorBindings' : stateful ? ', state, stepId' : name === credentialFunction.name ? ', stepId' : ''}) {\n  ${body}\n}`).join('\n\n')}

module.exports = { environmentURL, ${apiClientProtected ? 'assertNativeApiClientReporter:apiClientResourceModule.assertPlaywrightReporter, configureNativeApiClientCase:apiClientResourceModule.configureCase, ' : ''}${includesApiNetwork ? 'assertApiNetworkRuntimeScope, finishNativeApiNetwork, ' : ''}${generatedPasswordProtected ? 'assertGeneratedPasswordRuntime, ' : ''}${credentialProtected ? 'assertCredentialRuntime, clearCredentialRuntime, ' : ''}${includesState ? 'createActionState, finishActionState, ' : ''}${definitions.map(({ name }) => name).join(', ')} }
`
  const files = [
    { path: 'actions.cjs', source: actionsSource },
    ...(includesAdvanced ? advancedArtifactFiles : []),
    { path: 'lifecycle.cjs', source: playwrightLifecycleSource },
    { path: 'managed-policy.cjs', source: playwrightOriginPolicySource },
    { path: 'direct-session.cjs', source: directSessionSource },
    { path: 'direct-https-reporter.cjs', source: directHttpsReporterSource },
    ...(sensitiveProtected ? [{ path: 'credential-reporter.cjs', source: credentialReporterSource }] : []),
    ...(usedFixtures.size
      ? [
          {
            path: 'native-fixtures.json',
            source:
              JSON.stringify(
                [...usedFixtures.values()].sort((a, b) => a.name.localeCompare(b.name)),
                null,
                2,
              ) + '\n',
          },
        ]
      : []),
    ...(apiClientProtected
      ? [
          {
            path: 'native-api-client-manifest.json',
            source: JSON.stringify(nativeApiClientManifest(input.cases)) + '\n',
          },
          { path: 'native-api-client-runtime.cjs', source: nativeApiClientRuntimeSource },
        ]
      : []),
    {
      path: 'playwright-fixtures.cjs',
      source: credentialProtected
        ? credentialFixtureSource(input.cases.length)
        : apiClientProtected
          ? apiClientPlaywrightFixture(playwrightFixtureSource)
          : reviewedDownloads
            ? reviewedDownloadPlaywrightFixture(playwrightFixtureSource)
            : playwrightFixtureSource,
    },
    {
      path: 'playwright.config.cjs',
      source: `${reviewedDownloads ? reviewedDownloadRuntime : ''}const { defineConfig } = require('@playwright/test')
const directHttps=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY==='authorized-request-v1'
${apiClientProtected ? "require('./native-api-client-runtime.cjs').preflight()\n" : includesApiNetwork ? "if(Object.keys(process.env).some(key=>key.startsWith('APPRAISE_NATIVE_API_CLIENT_')))throw Error('Unexpected private API client credentials.')\n" : ''}
if(process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY && (!directHttps || ${sensitiveProtected || containsStaging || usedFixtures.size > 0 || input.cases.some(c => c.steps.some(s => s.reviewedExtension)) || Boolean(input.reviewedExtensions?.length)}))
  throw Error('Managed direct HTTPS does not admit credential, custom, or staged artifact source.')
if(directHttps)process.env.PLAYWRIGHT_NO_COPY_PROMPT='1'
${generatedPasswordProtected ? "if(process.env.DEBUG||process.env.PWDEBUG||process.env.NODE_DEBUG||process.env.PLAYWRIGHT_DEBUG||process.argv.some(a=>/^--(?:reporter|trace|debug)(?:=|$)/.test(a)))throw Error('Generated passwords require the reviewed protected reporter and trace settings.')" : ''}
${sensitiveProtected ? "process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'\n" : ''}const nativePermissionWait=process.env.APPRAISE_NATIVE_PERMISSION_MODE==='per-request-v1'?Number(process.env.APPRAISE_NATIVE_PERMISSION_WAIT_MS||2000):0
if(nativePermissionWait!==0&&(!Number.isSafeInteger(nativePermissionWait)||nativePermissionWait<200||nativePermissionWait>600000))
  throw Error('Native permission wait is outside its bounded interval.')
module.exports = defineConfig({ testDir: './tests', workers: 1, retries: 0, timeout: 60000+nativePermissionWait,
  use: { browserName: 'chromium', headless: true, ...(process.env.APPRAISE_NATIVE_POLICY === '1' ? {serviceWorkers:'block'} : {})${includesApiNetwork ? ", serviceWorkers:'block'" : ''} ${sensitiveProtected ? ", trace:'off', screenshot:'off', video:'off'" : ", ...(directHttps?{trace:'off',screenshot:'off',video:'off'}:{})"} },
  reporter: ${sensitiveProtected ? "[['./credential-reporter.cjs']]" : "directHttps?[['./direct-https-reporter.cjs']]:[['list'], ['json', { outputFile: 'test-results/report.json' }]]"} })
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
            ...(includesAdvanced
              ? { engines: { node: '>=22.13.0' }, devDependencies: advancedArtifactDependencyVersions }
              : {}),
          },
          null,
          2,
        ) + '\n',
    },
    {
      path: 'package-lock.json',
      source:
        JSON.stringify(
          includesAdvanced
            ? mergeAdvancedArtifactLock(includesFaker ? playwrightFakerPackageLock : playwrightPackageLock)
            : includesFaker
              ? playwrightFakerPackageLock
              : playwrightPackageLock,
          null,
          2,
        ) + '\n',
    },
    ...reviewedFiles.values(),
    ...specs,
  ].sort((a, b) => a.path.localeCompare(b.path))
  const sourceHash = 'sha256:' + createHash('sha256').update(JSON.stringify(files)).digest('hex')
  return { engine: 'playwright' as const, files, stepMappings, entrypoint: ['playwright', 'test'], sourceHash }
}

export const nativePlaywrightAllOperationIds = Object.freeze(
  [...Object.keys(functions), structuredLocatorId, structuredPageId].sort(),
)
export const nativePlaywrightOperationIds = Object.freeze(
  nativePlaywrightAllOperationIds.filter(id => !isAdvancedArtifact(id) && !isNativeApiNetworkOperation(id)),
)
export const isNativePlaywrightMutating = (id: string) =>
  isNativeSessionOperation(id) ||
  mutating.has(id) ||
  functions[id]?.mutates === true ||
  id === structuredLocatorId ||
  id === structuredPageId
