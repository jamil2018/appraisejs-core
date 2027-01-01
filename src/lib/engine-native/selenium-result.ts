import { verifyNativeFlowEvidence, flowSkipReceiptSchema, flowDecisionReceiptSchema } from './native-flow-result'
import { nativeFlowEvidenceSchema, type NativeFlowEvidence } from './native-scenario-flow'
import { z } from 'zod'
import { advancedMetricSchema, validateAdvancedMetricReceiptSet } from './advanced-artifact-bundle'

/** A normal Node.js test reporter; it consumes the native runner's event stream, not browser state. */
export const seleniumNativeReporter = `// Native node:test reporter for AppraiseJS. No execution or replay.
module.exports = async function*(source) {
  const byFile = new Map()
  const invalid = []
  let summary
  const row = file => {
    if (!byFile.has(file)) byFile.set(file, {steps: []})
    return byFile.get(file)
  }
  const bounded = value => String(value ?? '').slice(0, 4000)
  for await (const event of source) {
    const {type, data} = event
    if (type === 'test:diagnostic' && data.message.startsWith('APPRAISE_SELENIUM_STEP ')) {
      try {
        if (!data.file || data.nesting !== 0) throw Error('no originating test file')
        row(data.file).steps.push(JSON.parse(data.message.slice('APPRAISE_SELENIUM_STEP '.length)))
      } catch { invalid.push('invalid step diagnostic') }
    }
    for (const [prefix,key] of [['APPRAISE_SELENIUM_FLOW_SKIP ','flowSkips'],['APPRAISE_SELENIUM_FLOW_DECISION ','flowDecisions']]) {
      if(type==='test:diagnostic' && data.message.startsWith(prefix)) {
        try {if(!data.file||data.nesting!==0)throw Error('no originating test file')
          const entry=row(data.file);entry[key]??=[];if(entry[key].length>=128)throw Error('flow receipt count exceeded')
          entry[key].push(JSON.parse(data.message.slice(prefix.length)))
        } catch {invalid.push('invalid flow diagnostic')}
      }
    }
    if (type === 'test:diagnostic' && data.message.startsWith('APPRAISE_SELENIUM_LIFECYCLE ')) {
      try {
        if (!data.file || data.nesting !== 0) throw Error('no originating test file')
        const entry = row(data.file)
        entry.lifecycle ??= []
        entry.lifecycle.push(JSON.parse(data.message.slice('APPRAISE_SELENIUM_LIFECYCLE '.length)))
      } catch { invalid.push('invalid lifecycle diagnostic') }
    }
    if (type === 'test:diagnostic' && data.message.startsWith('APPRAISE_SELENIUM_ARTIFACT ')) {
      try {
        if (!data.file || data.nesting !== 0) throw Error('no originating test file')
        const entry = row(data.file)
        entry.artifacts ??= []
        if(entry.artifacts.length>=16)throw Error('native artifact receipt count exceeded')
        entry.artifacts.push(JSON.parse(data.message.slice('APPRAISE_SELENIUM_ARTIFACT '.length)))
      } catch { invalid.push('invalid native artifact diagnostic') }
    }
    if (type === 'test:diagnostic' && data.message.startsWith('APPRAISE_SELENIUM_POLICY ')) {
      try {
        if (!data.file || data.nesting !== 0) throw Error('no originating test file')
        const entry = row(data.file)
        if(entry.policy) throw Error('duplicate managed policy receipt')
        entry.policy=JSON.parse(data.message.slice('APPRAISE_SELENIUM_POLICY '.length))
      } catch { invalid.push('invalid managed policy diagnostic') }
    }
    if (type === 'test:pass' || type === 'test:fail') {
      const match = /^([A-Za-z0-9._:-]+): /.exec(data.name)
      if (data.nesting !== 0 || !data.file || !match || data.todo) {
        invalid.push('unexpected native terminal test')
        continue
      }
      const entry = row(data.file)
      if (entry.caseId) { invalid.push('duplicate native terminal test'); continue }
      entry.caseId = match[1]
      entry.outcome = data.skip ? 'skipped' : type === 'test:pass' ? 'passed' : 'failed'
      if (type === 'test:fail') entry.error = bounded(data.details?.error?.cause?.message || data.details?.error?.message)
    }
    if (type === 'test:summary' && !data.file) {
      if (summary) invalid.push('duplicate native summary')
      summary = {success: data.success, counts: data.counts}
    }
  }
  yield JSON.stringify({version: 1, engine: 'selenium', cases: [...byFile.values()], invalid, summary}) + '\\n'
}
`

const identifier = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const stepStatus = z.enum(['passed', 'failed', 'error'])
const stepSchema = z
  .object({
    caseId: identifier,
    stepId: identifier,
    status: stepStatus,
    durationMs: z.number().finite().nonnegative(),
    error: z.string().max(4000).optional(),
    advancedMetric: advancedMetricSchema.optional(),
    diagnostic: z
      .union([
        z.object({ type: z.literal('synthetic'), value: z.string().max(1024) }).strict(),
        z
          .object({
            type: z.enum(['string', 'sensitive', 'download', 'artifactPath', 'screenshot', 'popup']),
            value: z.literal('[REDACTED]'),
          })
          .strict(),
      ])
      .optional(),
  })
  .strict()
const lifecycleEvents = ['launch-intent', 'session-created', 'driver-quit-completed'] as const
const lifecycleSchema = z.object({ caseId: identifier, event: z.enum(lifecycleEvents) }).strict()
const policyBase = z.object({
  caseId: identifier,
  continuedReadRequests: z.number().int().nonnegative(),
  proxiedReadAttempts: z.number().int().nonnegative(),
  unscopedWireDenials: z.number().int().nonnegative(),
})
const permissionId = z.string().uuid()
const tlsTrustHash = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const permissionPolicy = policyBase.extend({
  permissionMode: z.literal('per-request-v1'),
  permissionRequests: z.number().int().nonnegative(),
  permissionApprovals: z.number().int().nonnegative(),
  permissionConsumes: z.number().int().nonnegative(),
  permissionViolations: z.literal(0),
  permissionRequestIds: z.array(permissionId).max(128),
  permissionConsumedIds: z.array(permissionId).max(128),
})
const coherentPermission = (row: z.infer<typeof permissionPolicy>) =>
  row.permissionRequests === row.permissionApprovals &&
  row.permissionApprovals === row.permissionConsumes &&
  row.permissionRequestIds.length === row.permissionRequests &&
  row.permissionConsumedIds.length === row.permissionConsumes &&
  new Set(row.permissionRequestIds).size === row.permissionRequestIds.length &&
  row.permissionRequestIds.every((id, index) => id === row.permissionConsumedIds[index])
const directPolicy = policyBase.extend({
  continuedReadRequests: z.literal(0),
  continuedMutationRequests: z.literal(0),
  proxiedReadAttempts: z.literal(0),
  proxiedMutationAttempts: z.literal(0),
  deniedRequests: z.literal(0),
  directTrustHash: tlsTrustHash,
  directTrustMode: z.enum(['custom-public-ca', 'node-builtin-ca']),
  directAuthorizedReadRequests: z.number().int().min(0).max(128),
  directAuthorizedMutationRequests: z.number().int().min(0).max(1),
  directUpstreamReadAttempts: z.number().int().min(0).max(128),
  directUpstreamMutationAttempts: z.number().int().min(0).max(1),
  directFulfilledResponses: z.number().int().min(0).max(128),
  directResponseBytes: z
    .number()
    .int()
    .min(0)
    .max(16 * 1024 * 1024),
  directDroppedCookieResponses: z.literal(0),
  tlsVerifiedRequests: z.number().int().min(0).max(128),
  tlsRejectedRequests: z.literal(0),
})
const coherentDirect = (row: z.infer<typeof directPolicy>) =>
  row.directAuthorizedReadRequests === row.directUpstreamReadAttempts &&
  row.directAuthorizedMutationRequests === row.directUpstreamMutationAttempts &&
  row.directFulfilledResponses === row.directUpstreamReadAttempts + row.directUpstreamMutationAttempts &&
  row.tlsVerifiedRequests === row.directFulfilledResponses
const directSessionPolicy = directPolicy.extend({
  directSessionPolicy: z.literal('ephemeral-exact-origin-cookie-v1'),
  directSessionAcceptedCookies: z.literal(1),
  directSessionCookieRequests: z.number().int().min(1).max(127),
  directSessionStrippedCookieResponses: z.literal(1),
  directSessionRejectedCookies: z.literal(0),
})
const coherentDirectSession = (row: z.infer<typeof directSessionPolicy>) =>
  coherentDirect(row) &&
  row.directSessionAcceptedCookies === row.directSessionStrippedCookieResponses &&
  row.directSessionCookieRequests <= row.directFulfilledResponses - row.directSessionAcceptedCookies
const policyReceipt = z.union([
  directSessionPolicy
    .extend({
      scope: z.literal('https-direct-session-authorized-read-v1'),
      mutationAllowed: z.literal(false),
      directAuthorizedMutationRequests: z.literal(0),
      directUpstreamMutationAttempts: z.literal(0),
    })
    .strict()
    .refine(coherentDirectSession, 'Incoherent direct HTTPS session read evidence'),
  directSessionPolicy
    .extend({
      scope: z.literal('https-direct-session-authorized-per-request-v1'),
      mutationAllowed: z.literal(true),
      permissionMode: z.literal('per-request-v1'),
      permissionRequests: z.number().int().min(0).max(1),
      permissionApprovals: z.number().int().min(0).max(1),
      permissionConsumes: z.number().int().min(0).max(1),
      permissionViolations: z.literal(0),
      permissionRequestIds: z.array(permissionId).max(1),
      permissionConsumedIds: z.array(permissionId).max(1),
    })
    .strict()
    .refine(
      row =>
        coherentDirectSession(row) &&
        coherentPermission(row) &&
        row.permissionConsumes === row.directUpstreamMutationAttempts,
      'Incoherent direct HTTPS session permission evidence',
    ),
  directPolicy
    .extend({
      scope: z.literal('https-direct-authorized-read-v1'),
      mutationAllowed: z.literal(false),
      directAuthorizedMutationRequests: z.literal(0),
      directUpstreamMutationAttempts: z.literal(0),
    })
    .strict()
    .refine(coherentDirect, 'Incoherent direct HTTPS read evidence'),
  directPolicy
    .extend({
      scope: z.literal('https-direct-authorized-per-request-v1'),
      mutationAllowed: z.literal(true),
      permissionMode: z.literal('per-request-v1'),
      permissionRequests: z.number().int().min(0).max(1),
      permissionApprovals: z.number().int().min(0).max(1),
      permissionConsumes: z.number().int().min(0).max(1),
      permissionViolations: z.literal(0),
      permissionRequestIds: z.array(permissionId).max(1),
      permissionConsumedIds: z.array(permissionId).max(1),
    })
    .strict()
    .refine(
      row =>
        coherentDirect(row) && coherentPermission(row) && row.permissionConsumes === row.directUpstreamMutationAttempts,
      'Incoherent direct HTTPS permission evidence',
    ),
  policyBase.extend({ scope: z.literal('http-loopback-get-head-v1') }).strict(),
  policyBase.extend({ scope: z.literal('https-loopback-get-head-v1'), tlsTrustHash }).strict(),
  policyBase
    .extend({
      scope: z.literal('http-loopback-credential-dom-v1'),
      credentialMode: z.literal('isolated-dom-v1'),
      credentialFillCount: z.number().int().min(1).max(128),
    })
    .strict(),
  policyBase
    .extend({
      scope: z.literal('http-loopback-credential-dom-v1'),
      credentialMode: z.literal('brokered-http-loopback-v1'),
      credentialFillCount: z.number().int().min(1).max(128),
      credentialRequestId: z.string().uuid(),
    })
    .strict(),
  policyBase
    .extend({
      scope: z.literal('https-loopback-credential-dom-v1'),
      tlsTrustHash,
      credentialMode: z.literal('brokered-https-loopback-v1'),
      credentialFillCount: z.number().int().min(1).max(128),
      credentialRequestId: z.string().uuid(),
    })
    .strict(),
  policyBase
    .extend({
      scope: z.literal('http-loopback-credential-auth-v1'),
      credentialMode: z.literal('brokered-http-loopback-v1'),
      credentialFillCount: z.literal(2),
      credentialRequestId: z.string().uuid(),
      permissionMode: z.literal('per-request-v1'),
      permissionRequests: z.literal(1),
      permissionApprovals: z.literal(1),
      permissionConsumes: z.literal(1),
      permissionViolations: z.literal(0),
      permissionRequestIds: z.array(permissionId).length(1),
      permissionConsumedIds: z.array(permissionId).length(1),
    })
    .strict()
    .refine(
      row => row.permissionRequestIds[0] === row.permissionConsumedIds[0],
      'Incoherent credential auth permission evidence',
    ),
  policyBase
    .extend({
      scope: z.literal('https-loopback-credential-auth-v1'),
      tlsTrustHash,
      credentialMode: z.literal('brokered-https-loopback-v1'),
      credentialFillCount: z.literal(2),
      credentialRequestId: z.string().uuid(),
      permissionMode: z.literal('per-request-v1'),
      permissionRequests: z.literal(1),
      permissionApprovals: z.literal(1),
      permissionConsumes: z.literal(1),
      permissionViolations: z.literal(0),
      permissionRequestIds: z.array(permissionId).length(1),
      permissionConsumedIds: z.array(permissionId).length(1),
    })
    .strict()
    .refine(
      row => row.permissionRequestIds[0] === row.permissionConsumedIds[0],
      'Incoherent credential auth permission evidence',
    ),
  permissionPolicy
    .extend({ scope: z.literal('http-loopback-per-request-v1') })
    .strict()
    .refine(coherentPermission, 'Incoherent native permission receipt'),
  permissionPolicy
    .extend({ scope: z.literal('https-loopback-per-request-v1'), tlsTrustHash })
    .strict()
    .refine(coherentPermission, 'Incoherent native HTTPS permission receipt'),
])
const artifactId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
const artifactReceipt = z
  .object({
    caseId: identifier,
    stepId: identifier,
    artifactId,
    kind: z.enum(['screenshot', 'download']),
    relativePath: z.string().min(1).max(240),
    fileName: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
      .refine(name => !name.endsWith('.') && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(name)),
    size: z
      .number()
      .int()
      .min(0)
      .max(16 * 1024 * 1024),
    sha256: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  })
  .strict()
  .refine(item => {
    const parts = item.relativePath.split('/')
    return (
      parts.length === 3 &&
      /^native-artifacts-[A-Za-z0-9]{6}$/.test(parts[0]) &&
      parts[1] === item.artifactId &&
      parts[2] === item.fileName &&
      (item.kind !== 'screenshot' || (item.fileName === 'screenshot.png' && item.size >= 24))
    )
  }, 'Invalid owned Selenium artifact receipt path or kind')
const reportCase = z
  .object({
    caseId: identifier,
    outcome: z.enum(['passed', 'failed', 'skipped']),
    error: z.string().max(4000).optional(),
    steps: z.array(stepSchema).max(128),
    flowSkips: z.array(flowSkipReceiptSchema).max(128).optional(),
    flowDecisions: z.array(flowDecisionReceiptSchema).max(128).optional(),
    lifecycle: z.array(lifecycleSchema).max(3).optional(),
    policy: policyReceipt.optional(),
    artifacts: z.array(artifactReceipt).max(16).optional(),
  })
  .strict()
const counts = z
  .object({
    tests: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    todo: z.number().int().nonnegative(),
  })
  .passthrough()
const reportSchema = z
  .object({
    version: z.literal(1),
    engine: z.literal('selenium'),
    cases: z.array(reportCase).max(256),
    invalid: z.array(z.string()).length(0),
    summary: z.object({ success: z.boolean(), counts }),
  })
  .strict()

export type SeleniumCaseStatus = 'passed' | 'failed' | 'skipped' | 'error'
export type SeleniumNativeResult = {
  cases: Array<{
    caseId: string
    status: SeleniumCaseStatus
    steps: Array<{
      stepId: string
      status: SeleniumCaseStatus
      durationMs?: number
      error?: string
      diagnostic?: z.infer<typeof stepSchema>['diagnostic']
      advancedMetric?: z.infer<typeof advancedMetricSchema>
      skipReason?: 'branch' | 'blocked' | 'missing'
    }>
  }>
}

/** Convert a complete native receipt; never fill absent evidence with a passing verdict. */
export function parseSeleniumNativeResult({
  reportText,
  exitCode,
  expectedCases,
  expectedHttpsTrustHash,
  expectedDirectHttpsTrustHash,
  expectedDirectHttpsSessionPolicy,
  expectedDiagnosticSteps,
  expectedAdvancedMetricSteps,
}: {
  reportText: string
  exitCode: number | null
  expectedCases: Array<{ caseId: string; stepIds: string[] }>
  expectedDiagnosticSteps?: Array<{ caseId: string; stepId: string }>
  expectedAdvancedMetricSteps?: Array<{ caseId: string; stepId: string; kind: 'visual' | 'accessibility' }>
  expectedCases: Array<{ caseId: string; stepIds: string[]; flow?: NativeFlowEvidence }>
  expectedHttpsTrustHash?: string
  expectedDirectHttpsTrustHash?: string
  expectedDirectHttpsSessionPolicy?: 'ephemeral-exact-origin-cookie-v1' | null
}): SeleniumNativeResult {
  const admittedTrust = expectedHttpsTrustHash === undefined ? undefined : tlsTrustHash.parse(expectedHttpsTrustHash)
  const admittedDirectTrust =
    expectedDirectHttpsTrustHash === undefined ? undefined : tlsTrustHash.parse(expectedDirectHttpsTrustHash)
  if (admittedTrust && admittedDirectTrust) throw Error('Ambiguous native Selenium HTTPS trust modes')
  if (
    expectedDirectHttpsSessionPolicy !== undefined &&
    (!admittedDirectTrust || ![null, 'ephemeral-exact-origin-cookie-v1'].includes(expectedDirectHttpsSessionPolicy))
  )
    throw Error('Invalid direct HTTPS session admission')
  if (Buffer.byteLength(reportText) > 8 * 1024 * 1024) throw new Error('Native Selenium report too large')
  const expected = z
    .array(
      z.object({
        caseId: identifier,
        stepIds: z.array(identifier).min(1).max(128),
        flow: nativeFlowEvidenceSchema.optional(),
      }),
    )
    .min(1)
    .max(256)
    .parse(expectedCases)
  if (
    new Set(expected.map(c => c.caseId)).size !== expected.length ||
    expected.some(c => new Set(c.stepIds).size !== c.stepIds.length)
  )
    throw new Error('Duplicate expected case or step ID')
  const diagnosticKeys = expectedDiagnosticSteps === undefined ? undefined : new Set<string>()
  for (const item of expectedDiagnosticSteps ?? []) {
    if (
      !expected.some(c => c.caseId === item.caseId && c.stepIds.includes(item.stepId)) ||
      diagnosticKeys!.has(item.caseId + '\0' + item.stepId)
    )
      throw Error('Invalid expected native diagnostic step')
    diagnosticKeys!.add(item.caseId + '\0' + item.stepId)
  }
  const report = reportSchema.parse(JSON.parse(reportText))
  const byId = new Map(report.cases.map(c => [c.caseId, c]))
  if (byId.size !== report.cases.length || byId.size !== expected.length || expected.some(c => !byId.has(c.caseId)))
    throw new Error('Missing, duplicate or unexpected native Selenium case')
  const seenArtifactIds = new Set<string>(),
    seenArtifactPaths = new Set<string>()
  for (const actual of report.cases) {
    let previous = -1,
      caseBytes = 0
    for (const step of actual.steps) {
      const expectedDiagnostic = diagnosticKeys?.has(actual.caseId + '\0' + step.stepId)
      if (step.diagnostic && step.status !== 'passed') throw Error('Diagnostic on incomplete native Action')
      if (diagnosticKeys && !!step.diagnostic !== (expectedDiagnostic && step.status === 'passed'))
        throw Error('Unexpected or missing reviewed native diagnostic')
    }
    const caseArtifacts = actual.artifacts ?? []
    for (const item of caseArtifacts) {
      const index = actual.steps.findIndex(step => step.stepId === item.stepId && step.status === 'passed')
      caseBytes += item.size
      if (
        item.caseId !== actual.caseId ||
        index < 0 ||
        index < previous ||
        seenArtifactIds.has(item.artifactId) ||
        seenArtifactPaths.has(item.relativePath) ||
        caseBytes > 32 * 1024 * 1024
      )
        throw new Error('Unmatched, duplicate, unordered or oversized Selenium artifact evidence')
      seenArtifactIds.add(item.artifactId)
      seenArtifactPaths.add(item.relativePath)
      previous = index
    }
    if (actual.outcome === 'skipped' && caseArtifacts.length)
      throw new Error('Native skip contains contradictory artifact evidence')
  }
  const totals = report.summary.counts
  const passes = report.cases.filter(c => c.outcome === 'passed').length
  const failures = report.cases.filter(c => c.outcome === 'failed').length
  const skips = report.cases.filter(c => c.outcome === 'skipped').length
  if (
    totals.tests !== expected.length ||
    totals.passed !== passes ||
    totals.failed !== failures ||
    totals.skipped !== skips ||
    totals.cancelled ||
    totals.todo ||
    report.summary.success !== (failures === 0) ||
    exitCode !== (failures === 0 ? 0 : 1)
  )
    throw new Error('Native Selenium summary/exit mismatch')
  return {
    cases: expected.map(({ caseId, stepIds, flow: expectedFlow }) => {
      const actual = byId.get(caseId)!
      const seen = actual.steps
      const flow = verifyNativeFlowEvidence({
        expectedStepIds: stepIds,
        flow: expectedFlow,
        observed: seen.map(s => ({ stepId: s.stepId, failed: s.status !== 'passed' })),
        skips: actual.flowSkips ?? [],
        decisions: actual.flowDecisions ?? [],
        outcome: actual.outcome,
      })
      if (actual.policy && actual.policy.caseId !== caseId)
        throw new Error('Managed Selenium policy receipt identity mismatch')
      if (actual.outcome === 'skipped' && actual.policy)
        throw new Error('Native skip contains contradictory policy evidence')
      if (actual.lifecycle?.some((event, index) => event.caseId !== caseId || event.event !== lifecycleEvents[index]))
        throw new Error('Invalid native browser lifecycle order or identity')
      if (
        seen.length > stepIds.length ||
        seen.some(
          (s, i) =>
            s.caseId !== caseId ||
            (!flow && (s.stepId !== stepIds[i] || (s.status !== 'passed' && i !== seen.length - 1))) ||
            (s.status === 'passed' ? s.error !== undefined : !s.error),
        )
      )
        throw new Error('Unmatched or invalid Selenium step evidence')
      const last = seen[seen.length - 1]
      if (
        actual.outcome === 'passed' &&
        ((flow ? !flow.complete : seen.length !== stepIds.length || last?.status !== 'passed') ||
          actual.error !== undefined)
      )
        throw new Error('Native pass lacks passing step evidence')
      if (actual.outcome === 'skipped' && (seen.length !== 0 || actual.error !== undefined || actual.lifecycle?.length))
        throw new Error('Native skip contains contradictory execution evidence')
      if (actual.outcome === 'failed' && !actual.error) throw new Error('Native failure lacks terminal error')
      if (!flow && actual.outcome === 'failed' && last?.status === 'passed' && actual.error?.startsWith('Step '))
        throw new Error('Native failed step missing diagnostic')
      if (actual.outcome === 'failed' && !last && actual.error?.startsWith('Step '))
        throw new Error('Native failed step missing diagnostic')
      // A failed assertion is only an assertion verdict if the native failure agrees; setup/teardown/driver
      // errors are infrastructure errors. A failure in teardown cannot launder a prior step result.
      const firstFailure = flow ? seen.find(s => s.stepId === flow.failedMain?.stepId) : last
      const assertionConfirmed =
        actual.outcome === 'failed' &&
        (!flow || !flow.cleanupFailed) &&
        firstFailure?.status === 'failed' &&
        actual.error?.startsWith('Step ' + firstFailure.stepId + ' failed: ')
      const status: SeleniumCaseStatus =
        actual.outcome === 'failed' ? (assertionConfirmed ? 'failed' : 'error') : actual.outcome
      if (
        admittedTrust &&
        (status === 'passed' || status === 'failed' || actual.policy) &&
        (!actual.policy || !('tlsTrustHash' in actual.policy) || actual.policy.tlsTrustHash !== admittedTrust)
      )
        throw Error('Managed Selenium HTTPS policy receipt differs from admitted trust.')
      if (
        admittedDirectTrust &&
        (status === 'passed' || status === 'failed' || actual.policy) &&
        (!actual.policy ||
          !('directTrustHash' in actual.policy) ||
          actual.policy.directTrustHash !== admittedDirectTrust)
      )
        throw Error('Managed Selenium direct HTTPS policy receipt differs from admitted trust.')
      if (
        expectedDirectHttpsSessionPolicy !== undefined &&
        (status === 'passed' || status === 'failed' || actual.policy) &&
        (!actual.policy ||
          ('directSessionPolicy' in actual.policy ? actual.policy.directSessionPolicy : null) !==
            expectedDirectHttpsSessionPolicy)
      )
        throw Error('Managed Selenium HTTPS session policy differs from admitted mode.')
      const metrics = validateAdvancedMetricReceiptSet(
        caseId,
        stepIds,
        seen.filter(s => s.status === 'passed').map(s => s.stepId),
        seen.filter(s => s.advancedMetric).map(s => ({ caseId, stepId: s.stepId, ...s.advancedMetric! })),
        expectedAdvancedMetricSteps,
      )
      return {
        caseId,
        status,
        steps: stepIds.map((stepId, index) => {
          const item = flow ? seen.find(s => s.stepId === stepId) : seen[index]
          return item
            ? {
                stepId,
                status: item.status,
                durationMs: item.durationMs,
                ...(item.error !== undefined && { error: item.error }),
                ...(item.diagnostic !== undefined && { diagnostic: item.diagnostic }),
                ...(metrics.has(stepId) && { advancedMetric: metrics.get(stepId)! }),
              }
            : {
                stepId,
                status: 'skipped' as const,
                ...(flow ? { skipReason: flow.skips.get(stepId)?.reason ?? 'missing' } : {}),
              }
        }),
      }
    }),
  }
}

/** Observed lifecycle events only. Not live supervisor authority or proof of process drain. */
export function parseSeleniumBrowserLifecycle(input: Parameters<typeof parseSeleniumNativeResult>[0]) {
  parseSeleniumNativeResult(input)
  return reportSchema
    .parse(JSON.parse(input.reportText))
    .cases.map(({ caseId, lifecycle }) => ({ caseId, events: (lifecycle ?? []).map(event => event.event) }))
}

/** Native receipt proves the optional HTTP loopback guard observed actual
 * continued native reads and proxy forwarding attempts, not blanket browser safety. */
export function parseSeleniumNativePolicyEvidence(input: Parameters<typeof parseSeleniumNativeResult>[0]) {
  parseSeleniumNativeResult(input)
  return reportSchema
    .parse(JSON.parse(input.reportText))
    .cases.map(({ caseId, policy }) => ({ caseId, policy: policy ?? null }))
}

/**
 * Metadata only; supervisor independently opens exact owned paths and verifies
 * byte count/hash. With an expected reviewed producer map, missing or unexpected
 * receipts are errors, never silently filled from another case.
 */
export function parseSeleniumNativeArtifactEvidence(
  input: Parameters<typeof parseSeleniumNativeResult>[0] & {
    expectedArtifactSteps?: Array<{ caseId: string; stepId: string; kind: 'screenshot' | 'download' }>
  },
) {
  const native = parseSeleniumNativeResult(input)
  const report = reportSchema.parse(JSON.parse(input.reportText))
  const rows = report.cases.map(({ caseId, artifacts }) => ({ caseId, artifacts: artifacts ?? [] }))
  const all = rows.flatMap(row => row.artifacts)
  if (all.length > 64 || all.reduce((sum, item) => sum + item.size, 0) > 64 * 1024 * 1024)
    throw Error('Native Selenium run artifact receipt limit exceeded')
  if (input.expectedArtifactSteps !== undefined) {
    const expected = z
      .array(z.object({ caseId: identifier, stepId: identifier, kind: z.enum(['screenshot', 'download']) }).strict())
      .max(32768)
      .parse(input.expectedArtifactSteps)
    const reviewed = new Map<string, (typeof expected)[number]>()
    const key = (caseId: string, stepId: string) => JSON.stringify([caseId, stepId])
    const stepsByCase = new Map(
      native.cases.map(c => [c.caseId, new Map(c.steps.map(step => [step.stepId, step.status]))]),
    )
    for (const item of expected) {
      const id = key(item.caseId, item.stepId)
      if (reviewed.has(id) || !stepsByCase.get(item.caseId)?.has(item.stepId))
        throw Error('Invalid expected native Selenium artifact producer')
      reviewed.set(id, item)
    }
    const found = new Set<string>()
    for (const receipt of all) {
      const id = key(receipt.caseId, receipt.stepId)
      const expectedItem = reviewed.get(id)
      if (
        !expectedItem ||
        expectedItem.kind !== receipt.kind ||
        found.has(id) ||
        stepsByCase.get(receipt.caseId)?.get(receipt.stepId) !== 'passed'
      )
        throw Error('Unexpected native Selenium artifact producer or kind')
      found.add(id)
    }
    for (const [id, item] of reviewed)
      if (stepsByCase.get(item.caseId)?.get(item.stepId) === 'passed' && !found.has(id))
        throw Error('Missing native Selenium artifact receipt for passed producer')
  }
  return rows
}
