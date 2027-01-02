import { verifyNativeFlowEvidence } from './native-flow-result'
import type { NativeFlowEvidence } from './native-scenario-flow'
import { z } from 'zod'
import { advancedMetricSchema, validateAdvancedMetricReceiptSet } from './advanced-artifact-bundle'

type Status = 'passed' | 'failed' | 'skipped' | 'error'
const variableDiagnostic = z.discriminatedUnion('type', [
  z
    .object({
      type: z.enum(['string', 'sensitive', 'download', 'artifactPath', 'screenshot', 'popup']),
      value: z.literal('[REDACTED]'),
    })
    .strict(),
  z.object({ type: z.literal('synthetic'), value: z.string().max(1000) }).strict(),
])
const variableDiagnosticReceipt = z
  .object({ caseId: z.string().min(1).max(1000), stepId: z.string().min(1).max(1000), diagnostic: variableDiagnostic })
  .strict()
type StepResult = {
  stepId: string
  status: Status
  durationMs?: number
  error?: string
  diagnostic?: z.infer<typeof variableDiagnostic>
  advancedMetric?: z.infer<typeof advancedMetricSchema>
  skipReason?: 'branch' | 'blocked' | 'missing'
}
type CaseResult = { caseId: string; status: Status; steps: StepResult[] }
const policyCount = z.number().int().min(0).max(1_000_000)
const policyReceiptSchema = z
  .object({
    version: z.literal('1'),
    scope: z.enum([
      'http-loopback-origin-method-v1',
      'http-loopback-per-request-v1',
      'https-loopback-origin-method-v1',
      'https-loopback-per-request-v1',
      'https-direct-authorized-read-v1',
      'https-direct-authorized-per-request-v1',
      'https-direct-session-authorized-read-v1',
      'https-direct-session-authorized-per-request-v1',
    ]),
    caseId: z.string().min(1).max(1000),
    mutationAllowed: z.boolean(),
    continuedReadRequests: policyCount,
    continuedMutationRequests: policyCount,
    proxiedReadAttempts: policyCount,
    proxiedMutationAttempts: policyCount,
    deniedRequests: policyCount,
    unscopedWireDenials: policyCount,
    tlsTrustHash: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    tlsVerifiedRequests: policyCount.optional(),
    tlsRejectedRequests: policyCount.optional(),
    directTrustHash: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    directTrustMode: z.enum(['custom-public-ca', 'node-builtin-ca']).optional(),
    directAuthorizedReadRequests: policyCount.optional(),
    directAuthorizedMutationRequests: policyCount.optional(),
    directUpstreamReadAttempts: policyCount.optional(),
    directUpstreamMutationAttempts: policyCount.optional(),
    directFulfilledResponses: policyCount.optional(),
    directResponseBytes: z
      .number()
      .int()
      .min(0)
      .max(16 * 1024 * 1024)
      .optional(),
    directDroppedCookieResponses: policyCount.optional(),
    directSessionPolicy: z.literal('ephemeral-exact-origin-cookie-v1').optional(),
    directSessionAcceptedCookies: z.number().int().min(0).max(1).optional(),
    directSessionCookieRequests: policyCount.optional(),
    directSessionStrippedCookieResponses: z.number().int().min(0).max(1).optional(),
    directSessionRejectedCookies: policyCount.optional(),

    permissionMode: z.literal('per-request-v1').optional(),
    permissionRequests: policyCount.optional(),
    permissionApprovals: policyCount.optional(),
    permissionConsumes: policyCount.optional(),
    permissionViolations: policyCount.optional(),
    permissionRequestIds: z.array(z.string().uuid()).max(128).optional(),
    permissionConsumedIds: z.array(z.string().uuid()).max(128).optional(),
  })
  .strict()
export type PlaywrightNativePolicyReceipt = z.infer<typeof policyReceiptSchema>
const credentialReceiptSchema = z
  .object({
    version: z.literal('1'),
    scope: z.enum(['http-loopback-credential-broker-v1', 'https-loopback-credential-broker-v1']),
    caseId: z.string().min(1).max(1000),
    environmentId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
    requestId: z.string().uuid(),
  })
  .strict()
const credentialFillSchema = z
  .object({
    caseId: z.string().min(1).max(1000),
    stepId: z.string().min(1).max(1000),
    field: z.enum(['username', 'password']),
  })
  .strict()
export type PlaywrightNativeCredentialReceipt = z.infer<typeof credentialReceiptSchema>
export type PlaywrightNativeCredentialFill = z.infer<typeof credentialFillSchema>

type PlaywrightNativeReportInput = {
  reportText: string
  exitCode: number | null
  expectedCases: Array<{ caseId: string; stepIds: string[]; flow?: NativeFlowEvidence }>
  requireManagedPolicy?: boolean
  requireManagedPermission?: boolean
  requireManagedHttpsPolicy?: boolean
  expectedHttpsTrustHash?: string
  requireManagedDirectHttpsPolicy?: boolean
  requireManagedDirectHttpsSessionPolicy?: boolean
  expectedDirectHttpsSessionPolicy?: 'ephemeral-exact-origin-cookie-v1' | null
  expectedDirectHttpsTrustHash?: string
  requireManagedCredentials?: boolean
  expectedCredentialEnvironmentId?: string
  expectedCredentialSteps?: Array<{ caseId: string; stepId: string }>
  expectedDiagnosticSteps?: Array<{ caseId: string; stepId: string }>
  expectedAdvancedMetricSteps?: Array<{ caseId: string; stepId: string; kind: 'visual' | 'accessibility' }>
}

const annotation = z.object({ type: z.string(), description: z.string().optional() })
const failure = z.object({ message: z.string().optional(), value: z.string().optional() })
const step = z.object({
  title: z.string(),
  duration: z.number().finite(),
  error: failure.optional(),
  // The prepared source contains exactly one top-level test.step per Action.
  // Nested application-defined test.step calls are not admitted by this contract.
  steps: z.array(z.unknown()).max(0).optional(),
})
const result = z.object({
  status: z.enum(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']),
  retry: z.literal(0),
  duration: z.number().finite().nonnegative(),
  error: failure.optional(),
  errors: z.array(failure),
  annotations: z.array(annotation),
  steps: z.array(step).max(128).optional(),
})
const test = z.object({
  annotations: z.array(annotation),
  expectedStatus: z.enum(['passed', 'skipped']),
  status: z.enum(['expected', 'unexpected', 'skipped']),
  results: z.array(result).length(1),
})
const report = z.object({
  errors: z.array(failure).max(0),
  suites: z.array(
    z.object({
      specs: z.array(z.object({ title: z.string(), tests: z.array(test).length(1) })),
      // No describes, retries or multiple projects are generated by this emitter.
      suites: z.array(z.unknown()).max(0).optional(),
    }),
  ),
})

function requireEvidence(condition: unknown, reason: string): asserts condition {
  if (!condition) throw Error('Invalid Playwright native report: ' + reason)
}

function boundedMessage(error: z.infer<typeof failure>): string | undefined {
  const message = error.message ?? error.value
  // Do not include reporter stack or snippets. A caller still owns any redaction
  // policy for dynamic error messages before exposing or persisting them.
  return message?.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').slice(0, 2_000)
}

/**
 * Parse evidence from the exact prepared Playwright artifact. Playwright JSON
 * does not retain matcherResult metadata, so an explicit Action-step annotation
 * emitted only when its native expect throws is required for assertion failure.
 * An ordinary runner/driver exception is never upgraded to a failed assertion.
 */
function projectPlaywrightNativeReport(input: PlaywrightNativeReportInput): {
  cases: CaseResult[]
  policyEvidence: Array<{ caseId: string; policyReceipt: PlaywrightNativePolicyReceipt | null }>
  credentialEvidence: Array<{
    caseId: string
    credentialReceipt: PlaywrightNativeCredentialReceipt | null
    fills: PlaywrightNativeCredentialFill[]
  }>
} {
  requireEvidence(input.reportText.length <= 8 * 1024 * 1024, 'report exceeds size bound')
  requireEvidence(input.exitCode === 0 || input.exitCode === 1, 'missing or unsupported process exit status')
  requireEvidence(input.expectedCases.length > 0 && input.expectedCases.length <= 256, 'invalid expected case count')
  const requireHttps = Boolean(input.requireManagedHttpsPolicy || input.expectedHttpsTrustHash)
  if (requireHttps)
    requireEvidence(
      typeof input.expectedHttpsTrustHash === 'string' && /^sha256:[a-f0-9]{64}$/.test(input.expectedHttpsTrustHash),
      'expected HTTPS public trust identity is required',
    )
  const expectedSession = input.expectedDirectHttpsSessionPolicy
  requireEvidence(
    expectedSession === undefined || expectedSession === null || expectedSession === 'ephemeral-exact-origin-cookie-v1',
    'unknown expected direct HTTPS session policy',
  )
  if (expectedSession !== undefined && input.requireManagedDirectHttpsSessionPolicy !== undefined)
    requireEvidence(
      Boolean(expectedSession) === input.requireManagedDirectHttpsSessionPolicy,
      'contradictory expected direct HTTPS session policy',
    )
  const requireDirectSession =
    expectedSession !== undefined ? Boolean(expectedSession) : Boolean(input.requireManagedDirectHttpsSessionPolicy)
  const requireDirectHttps = Boolean(
    input.requireManagedDirectHttpsPolicy ||
    input.expectedDirectHttpsTrustHash ||
    requireDirectSession ||
    expectedSession !== undefined,
  )
  if (requireDirectHttps)
    requireEvidence(
      !requireHttps &&
        typeof input.expectedDirectHttpsTrustHash === 'string' &&
        /^sha256:[a-f0-9]{64}$/.test(input.expectedDirectHttpsTrustHash),
      'expected direct HTTPS public trust identity is required',
    )

  const expected = new Map<string, string[]>()
  const expectedFlows = new Map(input.expectedCases.flatMap(c => (c.flow ? [[c.caseId, c.flow] as const] : [])))
  for (const { caseId, stepIds } of input.expectedCases) {
    requireEvidence(!!caseId && !expected.has(caseId), 'duplicate or empty expected case ID')
    requireEvidence(
      stepIds.length > 0 && stepIds.length <= 128 && stepIds.every(Boolean) && new Set(stepIds).size === stepIds.length,
      'invalid expected step IDs',
    )
    expected.set(caseId, stepIds)
  }
  const parsed = report.parse(JSON.parse(input.reportText))
  const projected = new Map<string, CaseResult>()
  const policyByCase = new Map<string, PlaywrightNativePolicyReceipt | null>()
  const credentialsByCase = new Map<
    string,
    { credentialReceipt: PlaywrightNativeCredentialReceipt | null; fills: PlaywrightNativeCredentialFill[] }
  >()
  const expectedCredentialSteps = new Map<string, Set<string>>()
  if (input.expectedCredentialSteps) {
    requireEvidence(input.expectedCredentialSteps.length <= 256 * 128, 'too many expected credential Actions')
    for (const item of input.expectedCredentialSteps) {
      const steps = expectedCredentialSteps.get(item.caseId) ?? new Set<string>()
      requireEvidence(
        expected.get(item.caseId)?.includes(item.stepId) && !steps.has(item.stepId),
        'invalid expected credential Action',
      )
      steps.add(item.stepId)
      expectedCredentialSteps.set(item.caseId, steps)
    }
  }
  for (const suite of parsed.suites) {
    for (const spec of suite.specs) {
      const test = spec.tests[0]
      const attempt = test.results[0]
      const caseIDs = test.annotations.filter(a => a.type === 'appraise.caseId')
      const attemptIDs = attempt.annotations.filter(a => a.type === 'appraise.caseId')
      const caseId = caseIDs[0]?.description
      requireEvidence(
        caseIDs.length === 1 &&
          attemptIDs.length === 1 &&
          !!caseId &&
          attemptIDs[0].description === caseId &&
          spec.title.startsWith(caseId + ': '),
        'case identity missing or contradictory',
      )
      const expectedSteps = expected.get(caseId)
      requireEvidence(expectedSteps && !projected.has(caseId), 'unexpected or duplicate case')
      const observed = attempt.steps ?? []
      const receiptRows = (annotations: z.infer<typeof annotation>[], type: string) =>
        annotations.filter(a => a.type === type).map(a => a.description)
      const skipRows = receiptRows(attempt.annotations, 'appraise.flowSkip')
      const decisionRows = receiptRows(attempt.annotations, 'appraise.flowDecision')
      requireEvidence(
        JSON.stringify(skipRows) === JSON.stringify(receiptRows(test.annotations, 'appraise.flowSkip')) &&
          JSON.stringify(decisionRows) === JSON.stringify(receiptRows(test.annotations, 'appraise.flowDecision')),
        'contradictory flow receipts',
      )
      const flow = verifyNativeFlowEvidence({
        expectedStepIds: expectedSteps,
        flow: expectedFlows.get(caseId),
        observed: observed.map(o => ({ stepId: o.title, failed: !!o.error || o.duration < 0 })),
        skips: skipRows.map(r => JSON.parse(r ?? '')),
        decisions: decisionRows.map(r => JSON.parse(r ?? '')),
        outcome: attempt.status === 'timedOut' || attempt.status === 'interrupted' ? 'interrupted' : attempt.status,
      })
      if (!flow)
        requireEvidence(
          observed.length <= expectedSteps.length &&
            observed.every((item, index) => item.title === expectedSteps[index]),
          'step IDs differ from the reviewed order',
        )
      const markerIDs = (annotations: z.infer<typeof annotation>[]) =>
        annotations.filter(a => a.type === 'appraise.assertionFailure').map(a => a.description)
      const markers = markerIDs(attempt.annotations)
      requireEvidence(
        JSON.stringify(markerIDs(test.annotations)) === JSON.stringify(markers) &&
          new Set(markers).size === markers.length &&
          (flow ? markers.length <= observed.length : markers.length <= 1) &&
          markers.every(id => observed.some(s => s.title === id && s.error)),
        'contradictory assertion marker',
      )
      // Dialog arming completes before a later Action raises the dialog.
      // Registration alone is not a successful handling receipt.
      const dialogIDs = (annotations: z.infer<typeof annotation>[], type: string) =>
        annotations.filter(a => a.type === type).map(a => a.description)
      const dialogIntents = dialogIDs(attempt.annotations, 'appraise.dialogIntent')
      const handledDialogs = dialogIDs(attempt.annotations, 'appraise.dialogHandled')
      requireEvidence(
        JSON.stringify(dialogIDs(test.annotations, 'appraise.dialogIntent')) === JSON.stringify(dialogIntents) &&
          JSON.stringify(dialogIDs(test.annotations, 'appraise.dialogHandled')) === JSON.stringify(handledDialogs) &&
          new Set(dialogIntents).size === dialogIntents.length &&
          new Set(handledDialogs).size === handledDialogs.length &&
          dialogIntents.every(id => observed.some(s => s.title === id)) &&
          handledDialogs.every(id => dialogIntents.includes(id) && observed.some(s => s.title === id && !s.error)),
        'contradictory dialog receipt',
      )
      const policyMarkers = dialogIDs(attempt.annotations, 'appraise.policyDenied')
      requireEvidence(
        JSON.stringify(dialogIDs(test.annotations, 'appraise.policyDenied')) === JSON.stringify(policyMarkers) &&
          policyMarkers.length <= 1 &&
          policyMarkers.every(marker => marker === 'managed-origin-method'),
        'contradictory managed policy receipt',
      )
      const policyDenied = policyMarkers.length === 1
      const receiptAnnotations = dialogIDs(attempt.annotations, 'appraise.policyReceipt')
      requireEvidence(
        JSON.stringify(dialogIDs(test.annotations, 'appraise.policyReceipt')) === JSON.stringify(receiptAnnotations) &&
          receiptAnnotations.length <= 1 &&
          receiptAnnotations.every(value => typeof value === 'string' && value.length <= 16384),
        'contradictory managed policy execution receipt',
      )
      let policyReceipt: PlaywrightNativePolicyReceipt | null = null
      if (receiptAnnotations.length) {
        try {
          policyReceipt = policyReceiptSchema.parse(JSON.parse(receiptAnnotations[0]!))
        } catch {
          throw Error('Invalid Playwright native report: malformed managed policy execution receipt')
        }
        requireEvidence(
          policyReceipt.caseId === caseId &&
            policyReceipt.deniedRequests > 0 === policyDenied &&
            (policyReceipt.mutationAllowed ||
              (policyReceipt.continuedMutationRequests === 0 && policyReceipt.proxiedMutationAttempts === 0)),
          'contradictory managed policy execution counts',
        )
        const p = policyReceipt
        const httpsScope = p.scope === 'https-loopback-origin-method-v1' || p.scope === 'https-loopback-per-request-v1'
        const sessionScope =
          p.scope === 'https-direct-session-authorized-read-v1' ||
          p.scope === 'https-direct-session-authorized-per-request-v1'
        const directScope =
          sessionScope ||
          p.scope === 'https-direct-authorized-read-v1' ||
          p.scope === 'https-direct-authorized-per-request-v1'
        const sessionFields = [
          p.directSessionPolicy,
          p.directSessionAcceptedCookies,
          p.directSessionCookieRequests,
          p.directSessionStrippedCookieResponses,
          p.directSessionRejectedCookies,
        ]
        requireEvidence(
          sessionScope
            ? sessionFields.every(value => value !== undefined) &&
                p.directDroppedCookieResponses === 0 &&
                p.directSessionAcceptedCookies === p.directSessionStrippedCookieResponses &&
                p.directSessionCookieRequests! <= p.directUpstreamReadAttempts! + p.directUpstreamMutationAttempts! &&
                (p.directSessionCookieRequests === 0 || p.directSessionAcceptedCookies === 1) &&
                (p.directSessionRejectedCookies === 0 || p.deniedRequests > 0)
            : sessionFields.every(value => value === undefined),
          'contradictory ephemeral exact-origin session receipt',
        )
        if (requireDirectHttps)
          requireEvidence(sessionScope === requireDirectSession, 'unexpected managed direct HTTPS session scope')
        const directFields = [
          p.directTrustHash,
          p.directTrustMode,
          p.directAuthorizedReadRequests,
          p.directAuthorizedMutationRequests,
          p.directUpstreamReadAttempts,
          p.directUpstreamMutationAttempts,
          p.directFulfilledResponses,
          p.directResponseBytes,
          p.directDroppedCookieResponses,
        ]
        requireEvidence(
          httpsScope
            ? p.tlsTrustHash !== undefined &&
                (!input.expectedHttpsTrustHash || p.tlsTrustHash === input.expectedHttpsTrustHash)
            : p.tlsTrustHash === undefined,
          'contradictory owned HTTPS trust evidence',
        )
        requireEvidence(
          httpsScope || directScope
            ? p.tlsVerifiedRequests !== undefined &&
                p.tlsRejectedRequests !== undefined &&
                (p.tlsRejectedRequests === 0 || p.deniedRequests > 0)
            : p.tlsVerifiedRequests === undefined && p.tlsRejectedRequests === undefined,
          'contradictory HTTPS transport evidence',
        )
        if (httpsScope)
          requireEvidence(
            p.tlsVerifiedRequests! <= p.proxiedReadAttempts + p.proxiedMutationAttempts,
            'contradictory relay TLS evidence',
          )
        if (directScope) {
          requireEvidence(
            directFields.every(v => v !== undefined) &&
              (!input.expectedDirectHttpsTrustHash || p.directTrustHash === input.expectedDirectHttpsTrustHash) &&
              p.continuedReadRequests === 0 &&
              p.continuedMutationRequests === 0 &&
              p.proxiedReadAttempts === 0 &&
              p.proxiedMutationAttempts === 0 &&
              p.directUpstreamReadAttempts! <= p.directAuthorizedReadRequests! &&
              p.directUpstreamMutationAttempts! <= p.directAuthorizedMutationRequests! &&
              p.tlsVerifiedRequests! <= p.directUpstreamReadAttempts! + p.directUpstreamMutationAttempts! &&
              p.directFulfilledResponses! <= p.tlsVerifiedRequests! &&
              p.directFulfilledResponses! + p.directDroppedCookieResponses! <= p.tlsVerifiedRequests! &&
              (p.directDroppedCookieResponses === 0 || p.deniedRequests > 0) &&
              p.directAuthorizedMutationRequests! <= 1 &&
              (p.mutationAllowed ||
                (p.directAuthorizedMutationRequests === 0 && p.directUpstreamMutationAttempts === 0)),
            'contradictory direct authorized HTTPS evidence',
          )
        } else
          requireEvidence(
            directFields.every(v => v === undefined),
            'unexpected direct HTTPS evidence',
          )
        if (p.permissionMode) {
          requireEvidence(
            (p.scope === 'http-loopback-per-request-v1' ||
              p.scope === 'https-loopback-per-request-v1' ||
              p.scope === 'https-direct-authorized-per-request-v1' ||
              p.scope === 'https-direct-session-authorized-per-request-v1') &&
              p.mutationAllowed &&
              p.permissionRequests !== undefined &&
              p.permissionApprovals !== undefined &&
              p.permissionConsumes !== undefined &&
              p.permissionViolations !== undefined &&
              p.permissionRequestIds !== undefined &&
              p.permissionConsumedIds !== undefined &&
              p.permissionRequestIds.length === p.permissionRequests &&
              p.permissionConsumedIds.length === p.permissionConsumes &&
              new Set(p.permissionRequestIds).size === p.permissionRequestIds.length &&
              new Set(p.permissionConsumedIds).size === p.permissionConsumedIds.length &&
              p.permissionConsumedIds.every(
                (id, index) =>
                  p.permissionRequestIds!.includes(id) &&
                  (index === 0 ||
                    p.permissionRequestIds!.indexOf(id) >
                      p.permissionRequestIds!.indexOf(p.permissionConsumedIds![index - 1])),
              ) &&
              p.permissionApprovals <= p.permissionRequests &&
              p.permissionConsumes <= p.permissionApprovals &&
              (directScope
                ? p.permissionConsumes === p.directUpstreamMutationAttempts &&
                  p.directAuthorizedMutationRequests! <= p.permissionApprovals
                : p.permissionConsumes === p.proxiedMutationAttempts &&
                  p.continuedMutationRequests === p.permissionApprovals) &&
              (p.permissionViolations === 0 || p.deniedRequests > 0),
            'contradictory one-use mutation permission receipt',
          )
        } else
          requireEvidence(
            (p.scope === 'http-loopback-origin-method-v1' ||
              p.scope === 'https-loopback-origin-method-v1' ||
              ((p.scope === 'https-direct-authorized-read-v1' ||
                p.scope === 'https-direct-session-authorized-read-v1') &&
                !p.mutationAllowed)) &&
              [
                p.permissionRequests,
                p.permissionApprovals,
                p.permissionConsumes,
                p.permissionViolations,
                p.permissionRequestIds,
                p.permissionConsumedIds,
              ].every(v => v === undefined),
            'unexpected permission count without scope',
          )
      }
      policyByCase.set(caseId, policyReceipt)
      const credentialDescriptors = dialogIDs(attempt.annotations, 'appraise.credentialReceipt')
      const fillDescriptors = dialogIDs(attempt.annotations, 'appraise.credentialFill')
      requireEvidence(
        JSON.stringify(dialogIDs(test.annotations, 'appraise.credentialReceipt')) ===
          JSON.stringify(credentialDescriptors) &&
          credentialDescriptors.length <= 1 &&
          credentialDescriptors.every(s => typeof s === 'string' && s.length <= 2000) &&
          JSON.stringify(dialogIDs(test.annotations, 'appraise.credentialFill')) === JSON.stringify(fillDescriptors) &&
          fillDescriptors.length <= 128 &&
          fillDescriptors.every(s => typeof s === 'string' && s.length <= 2300),
        'contradictory managed credential evidence',
      )
      let credentialReceipt: PlaywrightNativeCredentialReceipt | null = null
      let fills: PlaywrightNativeCredentialFill[] = []
      try {
        if (credentialDescriptors.length)
          credentialReceipt = credentialReceiptSchema.parse(JSON.parse(credentialDescriptors[0]!))
        fills = fillDescriptors.map(s => credentialFillSchema.parse(JSON.parse(s!)))
      } catch {
        throw Error('Invalid Playwright native report: malformed credential receipt')
      }
      requireEvidence(
        (!!credentialReceipt || !fills.length) &&
          (!credentialReceipt ||
            (credentialReceipt.caseId === caseId &&
              (!input.expectedCredentialEnvironmentId ||
                credentialReceipt.environmentId === input.expectedCredentialEnvironmentId))) &&
          new Set(fills.map(f => f.stepId)).size === fills.length &&
          fills.every(
            f =>
              f.caseId === caseId &&
              observed.some(s => s.title === f.stepId && !s.error && s.duration >= 0) &&
              (!input.expectedCredentialSteps || expectedCredentialSteps.get(caseId)?.has(f.stepId)),
          ),
        'credential evidence differs from the reviewed case, environment or completed Action',
      )
      if (input.expectedCredentialSteps && credentialReceipt)
        for (const stepId of expectedCredentialSteps.get(caseId) ?? []) {
          requireEvidence(
            observed.some(s => s.title === stepId && !s.error && s.duration >= 0) ===
              fills.some(f => f.stepId === stepId),
            'missing managed credential fill receipt',
          )
        }
      credentialsByCase.set(caseId, { credentialReceipt, fills })
      if (credentialReceipt && policyReceipt)
        requireEvidence(
          credentialReceipt.scope === 'http-loopback-credential-broker-v1'
            ? policyReceipt?.scope === 'http-loopback-per-request-v1'
            : policyReceipt?.scope === 'https-loopback-per-request-v1',
          'credential receipt differs from the exact managed transport scope',
        )
      const hasManagedCredentialEvidence =
        !!credentialReceipt &&
        fills.some(f => f.field === 'password') &&
        ((credentialReceipt.scope === 'http-loopback-credential-broker-v1' &&
          policyReceipt?.scope === 'http-loopback-per-request-v1') ||
          (credentialReceipt.scope === 'https-loopback-credential-broker-v1' &&
            policyReceipt?.scope === 'https-loopback-per-request-v1')) &&
        policyReceipt.permissionMode === 'per-request-v1'

      const hasHttpsEvidence =
        !!policyReceipt &&
        (policyReceipt.scope === 'https-loopback-origin-method-v1' ||
          policyReceipt.scope === 'https-loopback-per-request-v1') &&
        (policyReceipt.tlsVerifiedRequests ?? 0) > 0 &&
        policyReceipt.tlsRejectedRequests === 0
      const directScope = !!policyReceipt && policyReceipt.scope.startsWith('https-direct-')
      const hasDirectHttpsEvidence =
        directScope &&
        !!policyReceipt &&
        (policyReceipt.tlsVerifiedRequests ?? 0) > 0 &&
        policyReceipt.tlsRejectedRequests === 0 &&
        policyReceipt.directDroppedCookieResponses === 0 &&
        (!policyReceipt.scope.startsWith('https-direct-session-') ||
          (policyReceipt.directSessionAcceptedCookies === 1 &&
            policyReceipt.directSessionStrippedCookieResponses === 1 &&
            (policyReceipt.directSessionCookieRequests ?? 0) > 0 &&
            policyReceipt.directSessionRejectedCookies === 0)) &&
        policyReceipt.directAuthorizedReadRequests === policyReceipt.directUpstreamReadAttempts &&
        policyReceipt.directAuthorizedMutationRequests === policyReceipt.directUpstreamMutationAttempts &&
        policyReceipt.directFulfilledResponses === policyReceipt.tlsVerifiedRequests &&
        policyReceipt.tlsVerifiedRequests ===
          policyReceipt.directUpstreamReadAttempts! + policyReceipt.directUpstreamMutationAttempts!
      if (policyReceipt?.scope.startsWith('https-') && !policyDenied)
        requireEvidence(
          directScope ? hasDirectHttpsEvidence : hasHttpsEvidence,
          'HTTPS verdict lacks actual verified transport evidence',
        )
      const unhandledDialogs = dialogIntents.filter(id => !handledDialogs.includes(id))
      const stoppedAt = observed.findIndex(s => s.error || s.duration < 0)
      if (!flow)
        requireEvidence(stoppedAt < 0 || stoppedAt === observed.length - 1, 'steps recorded after an Action error')

      let status: Status
      if (attempt.status === 'passed') {
        requireEvidence(
          test.expectedStatus === 'passed' &&
            test.status === 'expected' &&
            !attempt.error &&
            !attempt.errors.length &&
            !markers.length &&
            !unhandledDialogs.length &&
            !policyDenied &&
            (!input.requireManagedPolicy || !!policyReceipt) &&
            (!input.requireManagedPermission || policyReceipt?.permissionMode === 'per-request-v1') &&
            (!requireHttps || hasHttpsEvidence) &&
            (!requireDirectHttps || hasDirectHttpsEvidence) &&
            ((!input.requireManagedCredentials && !credentialReceipt) || hasManagedCredentialEvidence) &&
            (!policyReceipt?.permissionMode ||
              (policyReceipt.permissionViolations === 0 &&
                policyReceipt.permissionRequests === policyReceipt.permissionApprovals &&
                policyReceipt.permissionApprovals === policyReceipt.permissionConsumes &&
                JSON.stringify(policyReceipt.permissionRequestIds) ===
                  JSON.stringify(policyReceipt.permissionConsumedIds))) &&
            (flow ? flow.complete : observed.length === expectedSteps.length) &&
            stoppedAt === -1,
          'incomplete or contradictory passing case',
        )
        status = 'passed'
      } else if (attempt.status === 'skipped') {
        requireEvidence(
          test.status === 'skipped' &&
            !observed.length &&
            !markers.length &&
            !dialogIntents.length &&
            !policyDenied &&
            !attempt.error &&
            !attempt.errors.length,
          'contradictory skipped case',
        )
        // Explicit mutation-policy skip is distinguishable from a runner that did not execute a case.
        status =
          test.expectedStatus === 'skipped' && attempt.annotations.some(a => a.type === 'skip') ? 'skipped' : 'error'
      } else {
        requireEvidence(
          test.expectedStatus === 'passed' && test.status !== 'expected',
          'unexpected failure classification',
        )
        if (attempt.status === 'failed') {
          requireEvidence(
            (!!attempt.error || attempt.errors.length > 0) && test.status === 'unexpected',
            'failed case lacks error evidence',
          )
          requireEvidence(
            observed.every(s => s.duration >= 0 || !!s.error),
            'unfinished failed Action',
          )
          status =
            markers.length === 1 &&
            (!flow || (!!flow.failedMain && !flow.cleanupFailed)) &&
            stoppedAt >= 0 &&
            observed[stoppedAt].title === markers[0] &&
            !!observed[stoppedAt].error &&
            !unhandledDialogs.length &&
            !policyDenied &&
            ((!input.requireManagedCredentials && !credentialReceipt) || hasManagedCredentialEvidence) &&
            (!requireHttps || hasHttpsEvidence) &&
            (!requireDirectHttps || hasDirectHttpsEvidence) &&
            attempt.errors.length === 1 &&
            !!attempt.error &&
            (observed[stoppedAt].error?.message ?? observed[stoppedAt].error?.value) ===
              (attempt.error.message ?? attempt.error.value)
              ? 'failed'
              : 'error'
        } else {
          // Timeout/interruption may finish the case without a complete step event.
          requireEvidence(markers.length === 0, 'interrupted case carries assertion marker')
          status = 'error'
        }
      }
      const expectedDiagnostics = input.expectedDiagnosticSteps?.filter(d => d.caseId === caseId).map(d => d.stepId)
      requireEvidence(
        !expectedDiagnostics ||
          (expectedDiagnostics.length <= 128 &&
            new Set(expectedDiagnostics).size === expectedDiagnostics.length &&
            expectedDiagnostics.every(id => expectedSteps.includes(id))),
        'invalid reviewed diagnostic Step IDs',
      )
      const diagnosticDescriptors = dialogIDs(attempt.annotations, 'appraise.variableDiagnostic')
      requireEvidence(
        JSON.stringify(dialogIDs(test.annotations, 'appraise.variableDiagnostic')) ===
          JSON.stringify(diagnosticDescriptors) &&
          diagnosticDescriptors.length <= 128 &&
          diagnosticDescriptors.every(s => typeof s === 'string' && s.length <= 2500),
        'contradictory variable diagnostics',
      )
      const diagnostics = new Map<string, z.infer<typeof variableDiagnostic>>()
      for (const descriptor of diagnosticDescriptors) {
        const receipt = variableDiagnosticReceipt.parse(JSON.parse(descriptor!))
        requireEvidence(
          receipt.caseId === caseId &&
            !diagnostics.has(receipt.stepId) &&
            (!expectedDiagnostics || expectedDiagnostics.includes(receipt.stepId)) &&
            observed.some(s => s.title === receipt.stepId && !s.error && s.duration >= 0),
          'diagnostic differs from a completed reviewed action',
        )
        diagnostics.set(receipt.stepId, receipt.diagnostic)
      }
      for (const id of expectedDiagnostics ?? [])
        requireEvidence(
          observed.some(s => s.title === id && !s.error && s.duration >= 0) === diagnostics.has(id),
          'missing reviewed diagnostic receipt',
        )
      const metricsDescriptors = dialogIDs(attempt.annotations, 'appraise.advancedMetrics')
      requireEvidence(
        JSON.stringify(dialogIDs(test.annotations, 'appraise.advancedMetrics')) ===
          JSON.stringify(metricsDescriptors) &&
          metricsDescriptors.length <= 128 &&
          metricsDescriptors.every(s => typeof s === 'string' && s.length <= 130000),
        'contradictory advanced metric receipt',
      )
      const metrics = validateAdvancedMetricReceiptSet(
        caseId,
        expectedSteps,
        observed.filter(s => !s.error && s.duration >= 0).map(s => s.title),
        metricsDescriptors.map(s => JSON.parse(s!)),
        input.expectedAdvancedMetricSteps,
      )
      const steps: StepResult[] = expectedSteps.map((stepId, index) => {
        const action = flow ? observed.find(s => s.title === stepId) : observed[index]
        if (!action)
          return {
            stepId,
            status: 'skipped',
            ...(flow ? { skipReason: flow.skips.get(stepId)?.reason ?? 'missing' } : {}),
          }
        const durationMs = action.duration >= 0 ? action.duration : undefined
        const uncertainTail = ['timedOut', 'interrupted'].includes(attempt.status) && action === observed.at(-1)
        const status: Status =
          action.error || action.duration < 0 || uncertainTail || unhandledDialogs.includes(stepId)
            ? markers.includes(stepId) && !policyDenied
              ? 'failed'
              : 'error'
            : 'passed'
        return {
          stepId,
          status,
          ...(durationMs === undefined ? {} : { durationMs }),
          ...(status === 'passed' && diagnostics.has(stepId) ? { diagnostic: diagnostics.get(stepId)! } : {}),
          ...(status === 'passed' && metrics.has(stepId) ? { advancedMetric: metrics.get(stepId)! } : {}),
          ...(action.error
            ? {
                error: policyDenied
                  ? 'Managed native browser request denied by origin or method policy.'
                  : boundedMessage(action.error),
              }
            : unhandledDialogs.includes(stepId)
              ? { error: 'No successful native dialog handling receipt.' }
              : {}),
        }
      })
      projected.set(caseId, { caseId, status, steps })
    }
  }
  requireEvidence(
    !input.expectedDiagnosticSteps ||
      (input.expectedDiagnosticSteps.length <= 256 * 128 &&
        input.expectedDiagnosticSteps.every(s => expected.has(s.caseId))),
    'unknown reviewed diagnostic case',
  )
  requireEvidence(projected.size === expected.size, 'missing expected cases')
  const cases = input.expectedCases.map(c => projected.get(c.caseId)!)
  const unsuccessful = cases.some(c => c.status === 'failed' || c.status === 'error')
  requireEvidence(unsuccessful === (input.exitCode === 1), 'case statuses contradict process exit code')
  return {
    cases,
    credentialEvidence: input.expectedCases.map(({ caseId }) => ({
      caseId,
      ...(credentialsByCase.get(caseId) ?? { credentialReceipt: null, fills: [] }),
    })),
    policyEvidence: input.expectedCases.map(({ caseId }) => ({
      caseId,
      policyReceipt: policyByCase.get(caseId) ?? null,
    })),
  }
}

/** Backward-compatible native result projection. Managed callers explicitly
 * require native policy evidence for every passing case. */
export function parsePlaywrightNativeResult(input: PlaywrightNativeReportInput): { cases: CaseResult[] } {
  return { cases: projectPlaywrightNativeReport(input).cases }
}
/** Independently validated policy counters; absent on ordinary portable runs.
 * Cancellation/error cannot invent a pass if the worker never emitted receipt. */
export function parsePlaywrightNativePolicyEvidence(input: PlaywrightNativeReportInput): {
  cases: Array<{ caseId: string; policyReceipt: PlaywrightNativePolicyReceipt | null }>
} {
  return { cases: projectPlaywrightNativeReport(input).policyEvidence }
}

const MAX_NATIVE_ARTIFACT_FILE = 16 * 1024 * 1024
const MAX_NATIVE_ARTIFACT_CASE = 32 * 1024 * 1024
const MAX_NATIVE_ARTIFACT_RUN = 64 * 1024 * 1024
const artifactReceiptSchema = z
  .object({
    caseId: z.string().min(1).max(1000),
    stepId: z.string().min(1).max(1000),
    artifactId: z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
    kind: z.enum(['screenshot', 'download']),
    relativePath: z.string().min(1).max(500),
    fileName: z.string().min(1).max(128),
    size: z.number().int().min(0).max(MAX_NATIVE_ARTIFACT_FILE),
    sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict()
export type PlaywrightNativeArtifactReceipt = z.infer<typeof artifactReceiptSchema>

function portableArtifactName(name: string) {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) &&
    !name.endsWith('.') &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)
  )
}
type ArtifactEvidenceInput = PlaywrightNativeReportInput & {
  expectedArtifactSteps?: Array<{ caseId: string; stepId: string; kind: 'screenshot' | 'download' }>
}

/** Native result receipt validation is independent of file ingestion. The
 * owner must open only these paths without following symlinks/hardlinks and
 * verify their size and SHA-256 again before persisting any bytes.
 */
export function parsePlaywrightNativeArtifactEvidence(input: ArtifactEvidenceInput): {
  cases: Array<{ caseId: string; artifacts: PlaywrightNativeArtifactReceipt[] }>
} {
  const projected = projectPlaywrightNativeReport(input).cases
  const raw = report.parse(JSON.parse(input.reportText))
  const expected = new Map(input.expectedCases.map(c => [c.caseId, new Set(c.stepIds)]))
  const expectedKinds = new Map<string, Map<string, 'screenshot' | 'download'>>()
  if (input.expectedArtifactSteps) {
    requireEvidence(input.expectedArtifactSteps.length <= 256 * 128, 'too many expected artifact-producing Actions')
    for (const item of input.expectedArtifactSteps) {
      const kindByStep = expectedKinds.get(item.caseId) ?? new Map<string, 'screenshot' | 'download'>()
      requireEvidence(
        expected.get(item.caseId)?.has(item.stepId) &&
          !kindByStep.has(item.stepId) &&
          ['screenshot', 'download'].includes(item.kind),
        'invalid expected artifact-producing Action',
      )
      kindByStep.set(item.stepId, item.kind)
      expectedKinds.set(item.caseId, kindByStep)
    }
  }
  const projectedByCase = new Map(projected.map(c => [c.caseId, c]))
  const receiptsByCase = new Map<string, PlaywrightNativeArtifactReceipt[]>()
  const ids = new Set<string>(),
    paths = new Set<string>()
  let total = 0
  for (const suite of raw.suites)
    for (const spec of suite.specs) {
      const test = spec.tests[0],
        attempt = test.results[0]
      const caseId = test.annotations.find(a => a.type === 'appraise.caseId')!.description!
      const pick = (items: Array<z.infer<typeof annotation>>) =>
        items.filter(a => a.type === 'appraise.artifactReceipt').map(a => a.description)
      const descriptors = pick(attempt.annotations)
      requireEvidence(
        JSON.stringify(pick(test.annotations)) === JSON.stringify(descriptors) &&
          descriptors.length <= 16 &&
          descriptors.every(d => typeof d === 'string' && d.length <= 3000),
        'contradictory native artifact receipts',
      )
      const projectedCase = projectedByCase.get(caseId)!
      let caseBytes = 0
      const receipts: PlaywrightNativeArtifactReceipt[] = []
      const steps = new Set<string>()
      for (const descriptor of descriptors) {
        let item: PlaywrightNativeArtifactReceipt
        try {
          item = artifactReceiptSchema.parse(JSON.parse(descriptor!))
        } catch {
          throw Error('Invalid Playwright native report: malformed staged artifact receipt')
        }
        const pieces = item.relativePath.split('/')
        requireEvidence(
          item.caseId === caseId &&
            projectedCase.steps.some(s => s.stepId === item.stepId && s.status === 'passed') &&
            !steps.has(item.stepId) &&
            !ids.has(item.artifactId) &&
            !paths.has(item.relativePath),
          'duplicate, wrong-case or incomplete staged artifact receipt',
        )
        requireEvidence(
          pieces.length === 5 &&
            pieces[0] === 'test-results' &&
            portableArtifactName(pieces[1]) &&
            pieces[2] === 'native-artifacts' &&
            pieces[3] === item.artifactId &&
            pieces[4] === item.fileName &&
            portableArtifactName(item.fileName),
          'staged artifact path outside owned output',
        )
        requireEvidence(
          item.kind !== 'screenshot' || (item.fileName === 'screenshot.png' && item.size > 0),
          'invalid screenshot receipt',
        )
        if (input.expectedArtifactSteps)
          requireEvidence(
            expectedKinds.get(caseId)?.get(item.stepId) === item.kind,
            'unexpected artifact-producing Action or kind',
          )
        caseBytes += item.size
        total += item.size
        requireEvidence(
          caseBytes <= MAX_NATIVE_ARTIFACT_CASE && total <= MAX_NATIVE_ARTIFACT_RUN && ids.size < 64,
          'native artifact manifest exceeds bound',
        )
        steps.add(item.stepId)
        ids.add(item.artifactId)
        paths.add(item.relativePath)
        receipts.push(item)
      }
      if (input.expectedArtifactSteps)
        for (const [stepId] of expectedKinds.get(caseId) ?? []) {
          const passed = projectedCase.steps.some(s => s.stepId === stepId && s.status === 'passed')
          requireEvidence(
            passed === steps.has(stepId),
            'missing or unexpected receipt for reviewed artifact-producing Action',
          )
        }
      receiptsByCase.set(caseId, receipts)
    }
  return { cases: input.expectedCases.map(({ caseId }) => ({ caseId, artifacts: receiptsByCase.get(caseId) ?? [] })) }
}

/** Credential broker receipts are value-free and scoped to completed native
 * Actions. Root owns the exact environment/case capability and admission. */
export function parsePlaywrightNativeCredentialEvidence(input: PlaywrightNativeReportInput): {
  cases: Array<{
    caseId: string
    credentialReceipt: PlaywrightNativeCredentialReceipt | null
    fills: PlaywrightNativeCredentialFill[]
  }>
} {
  return { cases: projectPlaywrightNativeReport(input).credentialEvidence }
}
