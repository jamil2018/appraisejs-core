import { readPreparedSavedLocators } from '@/lib/quality-journey/saved-locator-snapshot'
import { hashCapsuleCommandReceipt, parseCanonicalCapsuleCommandReceipt } from './command-receipt-contract'
import {
  canonicalRuntimeCapsuleJson as canonical,
  hashRuntimeCapsuleBytes,
  hashRuntimeCapsuleValue,
  parseCanonicalRuntimeCapsuleManifest,
} from './contracts'
import { compileReviewedJourney, isNativePilotEnvironment } from './journey-native-plan'
import { reviewedSupplementalLocators, type JourneyCapsuleSource } from './journey-source'
import { validateExpectedCaseEvidence, resolveSealedEnvironment } from './preflight-validators'
import { pageCapabilities, viewportWidthExpectation } from '@/lib/native-compiler/page-capabilities'
import { strictLocatorExpectation } from '@/lib/native-compiler/strict-locator'

/** Supply persisted run identities and the result of loadJourneyCapsuleSource separately from the capsule files. */
type TrustedScope = {
  projectId: string
  runId: string
  testRunId: string
  environmentId: string
  environmentSnapshotHash: string
  manifestHash: string
  baseUrl: string
  browserEngine: string
  hasCredentials: boolean
  journey: Pick<JourneyCapsuleSource, 'identity' | 'selection'> &
    Partial<Pick<JourneyCapsuleSource, 'supplementalLocators'>>
}

type CapsuleBytes = {
  manifestJson: string
  commandReceiptJson: string
  expectedCases: Buffer
  script: Buffer
}

function requireMatch(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new Error('Typed native selection: ' + reason)
}

/**
 * Shadow check of sealed selection semantics. Does not access storage, spawn processes, examine live
 * installation state or grant admission. The caller must independently verify file custody and run authority.
 */
export function verifyTypedNativeSelection(scope: TrustedScope, bytes: CapsuleBytes) {
  const manifest = parseCanonicalRuntimeCapsuleManifest(bytes.manifestJson)
  const receipt = parseCanonicalCapsuleCommandReceipt(bytes.commandReceiptJson)
  const owner = receipt.ownership
  const native = receipt.nativeExecution
  requireMatch(
    hashRuntimeCapsuleValue(manifest) === scope.manifestHash &&
      manifest.commandReceipt.hash === hashCapsuleCommandReceipt(receipt) &&
      manifest.source.kind === 'AUTHORED_TEST_SNAPSHOT' &&
      owner.sourceKind === manifest.source.kind &&
      owner.sourceHash === manifest.source.sourceHash &&
      owner.validationHash === manifest.validationHash &&
      owner.operationHash === manifest.operationHash &&
      owner.projectionHash === manifest.projectionHash &&
      owner.compilerReceiptHash === manifest.receiptHash &&
      owner.runtimeInputHash === manifest.runtimeInputHash &&
      owner.targetProjectId === scope.projectId &&
      manifest.projectId === scope.projectId &&
      owner.runId === scope.runId &&
      manifest.runId === scope.runId &&
      owner.testRunId === scope.testRunId,
    'capsule ownership or seal differs',
  )
  requireMatch(native !== undefined, 'a sealed native command is required')
  const { identity, selection } = scope.journey
  requireMatch(!identity.members, 'native execution requires a single Journey scenario')
  const selected = selection[0]
  requireMatch(
    selection.length === 1 &&
      selected !== undefined &&
      native.target === identity.nativeTarget &&
      native.nativePreflight === identity.nativePreflight &&
      native.scenarioRevisionId === identity.scenarioRevisionId &&
      native.scenarioContentHash === identity.scenarioContentHash,
    'frozen scenario or native target differs',
  )
  requireMatch(
    isNativePilotEnvironment(scope.baseUrl, scope.browserEngine, scope.hasCredentials) &&
      receipt.selection.environmentId === scope.environmentId &&
      receipt.environment.entries.every(entry => entry.source === 'literal'),
    'frozen environment is outside the qualified cohort',
  )
  const env = resolveSealedEnvironment(receipt)
  requireMatch(
    env.APPRAISE_BASE_URL === scope.baseUrl && env.BROWSER === 'chromium' && env.TEST_RUN_ID === scope.runId,
    'sealed environment differs',
  )
  const snapshot = {
    schemaVersion: '1',
    targetProjectId: scope.projectId,
    targetFingerprint: identity.targetFingerprint,
    environmentId: scope.environmentId,
    browserEngine: scope.browserEngine,
    selection,
    journey: identity,
    environmentSnapshotHash: scope.environmentSnapshotHash,
  }
  const supplemental = scope.journey.supplementalLocators ?? []
  const saved = readPreparedSavedLocators(scope.projectId, identity.manifestJson, identity.resourceHashes) ?? []
  if (['4', '5', '6', '7', '8', '9', '10'].includes(native.compiler.version)) {
    const derived = reviewedSupplementalLocators({ ...identity, targetProjectId: scope.projectId })
    requireMatch(
      derived.length + saved.length > 0 &&
        supplemental.every(locator => locator.updatedAt instanceof Date && locator.updatedAt.getTime() === 0) &&
        canonical(supplemental) === canonical(derived),
      'independently captured supplemental locator bindings differ from the approved revision',
    )
  } else {
    requireMatch(
      saved.length + supplemental.length === 0,
      'older native compiler receipts require a locator-free selection',
    )
  }
  const locators = [...saved, ...supplemental]
    .map(({ id, name, value, locatorGroupId }) => ({ id, name, value, locatorGroupId }))
    .sort((left, right) => left.id.localeCompare(right.id))
  requireMatch(
    canonical({ ...snapshot, locators }) === canonical(manifest.source.snapshot) &&
      hashRuntimeCapsuleValue(manifest.source.snapshot) === owner.sourceHash &&
      !manifest.extensions.length,
    'frozen selection or locator inventory differs, or uses an extension',
  )
  const validationId = 'authored_' + hashRuntimeCapsuleValue(snapshot).slice('sha256:'.length)
  const { suite, testCase } = selected
  const expected = {
    validationId,
    suiteId: suite.id,
    caseId: testCase.id,
    scenarioId: 'authored-scenario-' + testCase.id,
  }
  validateExpectedCaseEvidence(bytes.expectedCases, receipt)
  const expectedCaseFiles = manifest.files.filter(file => file.role === 'expected-cases')
  requireMatch(
    expectedCaseFiles.length === 1 &&
      expectedCaseFiles[0]!.path === receipt.outputs.evidence.expectedCasesPath &&
      expectedCaseFiles[0]!.hash === receipt.outputs.evidence.expectedCasesHash &&
      expectedCaseFiles[0]!.size === bytes.expectedCases.length,
    'expected-case file differs',
  )
  requireMatch(
    expected.suiteId === identity.suiteId &&
      expected.caseId === identity.testCaseId &&
      canonical([expected]) === canonical(manifest.expectedCases) &&
      canonical([expected]) === canonical(receipt.selection.expectedCases) &&
      receipt.selection.tagExpression ===
        `(@appraise_validation_${validationId} and @ts_${suite.id} and @tc_${testCase.id})` &&
      testCase.steps.every((step, index) => step.order === index) &&
      canonical(testCase.steps.map(step => step.invocation)) === canonical(manifest.rootInvocations),
    'case set or ordered invocation mapping differs',
  )
  const compiled = compileReviewedJourney({
    identity,
    selection,
    definitions: manifest.stepDefinitions,
    locators,
    baseUrl: scope.baseUrl,
    target: native.target,
  })
  requireMatch(
    compiled.planHash === native.planHash &&
      compiled.sourceHash === native.sourceHash &&
      canonical(compiled.compiler) === canonical(native.compiler) &&
      compiled.filename === native.script &&
      hashRuntimeCapsuleBytes(bytes.script) === compiled.sourceHash &&
      manifest.files.filter(f => f.role === 'native-script').length === 1 &&
      manifest.files.some(
        f =>
          f.role === 'native-script' &&
          f.path === native.script &&
          f.hash === compiled.sourceHash &&
          f.size === bytes.script.length,
      ),
    'recompiled plan or script differs',
  )
  const steps = testCase.steps.map((step, index) => {
    const operation = compiled.operationIds[index]
    const expectation =
      operation === pageCapabilities[0].id
        ? viewportWidthExpectation
        : (strictLocatorExpectation(operation, step.invocation.inputs) ?? step.invocation.inputs.expected)
    return {
      id: step.id,
      approvedStepId: compiled.approvedStepIds[index],
      gherkinStep: step.gherkinStep,
      ...(typeof expectation === 'string' ? { expected: expectation } : {}),
    }
  })
  requireMatch(
    native.caseTitle === testCase.title && canonical(native.steps) === canonical(steps),
    'approved step or expectation mapping differs',
  )
  return {
    expectedCase: expected,
    selectedStepIds: steps.map(step => step.id),
    approvedStepIds: compiled.approvedStepIds,
    compiler: native.compiler,
    target: native.target,
    planHash: native.planHash,
    sourceHash: native.sourceHash,
  }
}
