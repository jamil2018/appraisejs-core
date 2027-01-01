import { z } from 'zod'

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
    if (type === 'test:diagnostic' && data.message.startsWith('APPRAISE_SELENIUM_LIFECYCLE ')) {
      try {
        if (!data.file || data.nesting !== 0) throw Error('no originating test file')
        const entry = row(data.file)
        entry.lifecycle ??= []
        entry.lifecycle.push(JSON.parse(data.message.slice('APPRAISE_SELENIUM_LIFECYCLE '.length)))
      } catch { invalid.push('invalid lifecycle diagnostic') }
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
const policyReceipt = z.union([
  policyBase.extend({ scope: z.literal('http-loopback-get-head-v1') }).strict(),
  policyBase
    .extend({
      scope: z.literal('http-loopback-per-request-v1'),
      permissionMode: z.literal('per-request-v1'),
      permissionRequests: z.number().int().nonnegative(),
      permissionApprovals: z.number().int().nonnegative(),
      permissionConsumes: z.number().int().nonnegative(),
      permissionViolations: z.literal(0),
      permissionRequestIds: z.array(permissionId).max(128),
      permissionConsumedIds: z.array(permissionId).max(128),
    })
    .strict()
    .refine(
      row =>
        row.permissionRequests === row.permissionApprovals &&
        row.permissionApprovals === row.permissionConsumes &&
        row.permissionRequestIds.length === row.permissionRequests &&
        row.permissionConsumedIds.length === row.permissionConsumes &&
        new Set(row.permissionRequestIds).size === row.permissionRequestIds.length &&
        row.permissionRequestIds.every((id, index) => id === row.permissionConsumedIds[index]),
      'Incoherent native permission receipt',
    ),
])
const reportCase = z
  .object({
    caseId: identifier,
    outcome: z.enum(['passed', 'failed', 'skipped']),
    error: z.string().max(4000).optional(),
    steps: z.array(stepSchema).max(128),
    lifecycle: z.array(lifecycleSchema).max(3).optional(),
    policy: policyReceipt.optional(),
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
    steps: Array<{ stepId: string; status: SeleniumCaseStatus; durationMs?: number; error?: string }>
  }>
}

/** Convert a complete native receipt; never fill absent evidence with a passing verdict. */
export function parseSeleniumNativeResult({
  reportText,
  exitCode,
  expectedCases,
}: {
  reportText: string
  exitCode: number | null
  expectedCases: Array<{ caseId: string; stepIds: string[] }>
}): SeleniumNativeResult {
  if (Buffer.byteLength(reportText) > 8 * 1024 * 1024) throw new Error('Native Selenium report too large')
  const expected = z
    .array(z.object({ caseId: identifier, stepIds: z.array(identifier).min(1).max(128) }))
    .min(1)
    .max(256)
    .parse(expectedCases)
  if (
    new Set(expected.map(c => c.caseId)).size !== expected.length ||
    expected.some(c => new Set(c.stepIds).size !== c.stepIds.length)
  )
    throw new Error('Duplicate expected case or step ID')
  const report = reportSchema.parse(JSON.parse(reportText))
  const byId = new Map(report.cases.map(c => [c.caseId, c]))
  if (byId.size !== report.cases.length || byId.size !== expected.length || expected.some(c => !byId.has(c.caseId)))
    throw new Error('Missing, duplicate or unexpected native Selenium case')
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
    cases: expected.map(({ caseId, stepIds }) => {
      const actual = byId.get(caseId)!
      const seen = actual.steps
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
            s.stepId !== stepIds[i] ||
            (s.status !== 'passed' && i !== seen.length - 1) ||
            (s.status === 'passed' ? s.error !== undefined : !s.error),
        )
      )
        throw new Error('Unmatched or invalid Selenium step evidence')
      const last = seen[seen.length - 1]
      if (
        actual.outcome === 'passed' &&
        (seen.length !== stepIds.length || last?.status !== 'passed' || actual.error !== undefined)
      )
        throw new Error('Native pass lacks passing step evidence')
      if (actual.outcome === 'skipped' && (seen.length !== 0 || actual.error !== undefined || actual.lifecycle?.length))
        throw new Error('Native skip contains contradictory execution evidence')
      if (actual.outcome === 'failed' && !actual.error) throw new Error('Native failure lacks terminal error')
      if (actual.outcome === 'failed' && last?.status === 'passed' && actual.error?.startsWith('Step '))
        throw new Error('Native failed step missing diagnostic')
      if (actual.outcome === 'failed' && !last && actual.error?.startsWith('Step '))
        throw new Error('Native failed step missing diagnostic')
      // A failed assertion is only an assertion verdict if the native failure agrees; setup/teardown/driver
      // errors are infrastructure errors. A failure in teardown cannot launder a prior step result.
      const assertionConfirmed =
        actual.outcome === 'failed' &&
        last?.status === 'failed' &&
        actual.error?.startsWith('Step ' + last.stepId + ' failed: ')
      const status: SeleniumCaseStatus =
        actual.outcome === 'failed' ? (assertionConfirmed ? 'failed' : 'error') : actual.outcome
      return {
        caseId,
        status,
        steps: stepIds.map((stepId, index) => {
          const item = seen[index]
          return item
            ? {
                stepId,
                status: item.status,
                durationMs: item.durationMs,
                ...(item.error !== undefined && { error: item.error }),
              }
            : { stepId, status: 'skipped' as const }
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
