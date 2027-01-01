import advancedLock from './advanced-artifact-package-lock.json' with { type: 'json' }
import { advancedArtifactDependencyVersions } from './advanced-artifact-contracts'
import { advancedArtifactRuntime, advancedPdfWorker } from './advanced-artifact-runtime'
import { z } from 'zod'

export const advancedArtifactFiles = [
  { path: 'advanced-artifact-runtime.cjs', source: advancedArtifactRuntime },
  { path: 'advanced-pdf-worker.cjs', source: advancedPdfWorker },
] as const

/** Called exactly once during preparation, not at runtime or export. */
export function mergeAdvancedArtifactLock<T extends { packages: Record<string, unknown> }>(base: T) {
  const packages = { ...base.packages }
  const root = packages[''] as { devDependencies?: Record<string, string> }
  packages[''] = {
    ...root,
    engines: { node: '>=22.13.0' },
    devDependencies: { ...root.devDependencies, ...advancedArtifactDependencyVersions },
  }
  for (const [name, value] of Object.entries(advancedLock.packages)) {
    if (!name) continue
    const existing = packages[name]
    if (existing && JSON.stringify(existing) !== JSON.stringify({ ...value, dev: true }))
      throw Error('Advanced dependency lock collision: ' + name)
    packages[name] = { ...value, dev: true }
  }
  return { ...base, packages }
}

const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const integer = z.number().int().nonnegative()
const rule = z.object({ id: z.string().regex(/^[a-z0-9-]{1,100}$/), count: integer.max(10000) }).strict()
const visual = z
  .object({
    width: integer.min(1),
    height: integer.min(1),
    pixels: integer.min(1).max(4 * 1024 * 1024),
    changed: integer,
    actualHash: hash,
    baselineHash: hash,
  })
  .strict()
  .refine(p => p.width * p.height === p.pixels && p.changed <= p.pixels)
const accessibility = z
  .object({
    violations: z.array(rule).max(1000),
    incomplete: z.array(rule).max(1000),
    violationCount: integer,
    incompleteCount: integer,
    passRules: integer,
  })
  .strict()
  .refine(
    p =>
      (p.passRules > 0 || p.violationCount > 0 || p.incompleteCount > 0) &&
      p.violationCount === p.violations.reduce((n, r) => n + r.count, 0) &&
      p.incompleteCount === p.incomplete.reduce((n, r) => n + r.count, 0),
  )
export const advancedMetricSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('visual'), metrics: visual }).strict(),
  z.object({ kind: z.literal('accessibility'), metrics: accessibility }).strict(),
])

type Metric = z.infer<typeof advancedMetricSchema>
type ExpectedMetric = { caseId: string; stepId: string; kind: 'visual' | 'accessibility' }
export function validateAdvancedMetricReceiptSet(
  caseId: string,
  stepIds: string[],
  passedSteps: string[],
  raw: unknown[],
  expected?: ExpectedMetric[],
) {
  if (raw.length > 128) throw Error('Advanced metrics exceed receipt limit.')
  const reviewed = expected?.filter(s => s.caseId === caseId)
  if (reviewed && new Set(reviewed.map(s => s.stepId)).size !== reviewed.length)
    throw Error('Duplicate reviewed metric Action.')
  const map = new Map<string, Metric>()
  for (const receipt of raw) {
    const {
      caseId: receiptCase,
      stepId,
      ...metric
    } = z
      .object({ caseId: z.string(), stepId: z.string(), kind: z.string(), metrics: z.unknown() })
      .strict()
      .parse(receipt)
    const value = advancedMetricSchema.parse(metric)
    if (
      receiptCase !== caseId ||
      !stepIds.includes(stepId) ||
      !passedSteps.includes(stepId) ||
      map.has(stepId) ||
      (reviewed && !reviewed.some(s => s.stepId === stepId && s.kind === value.kind))
    )
      throw Error('Advanced metric does not match reviewed successful Action.')
    map.set(stepId, value)
  }
  for (const item of reviewed ?? [])
    if (!stepIds.includes(item.stepId) || passedSteps.includes(item.stepId) !== map.has(item.stepId))
      throw Error('Reviewed advanced metric evidence missing.')
  return map
}

/** Read only the exact safe normalized metric payload, never raw runner logs. */
export function readNativeAdvancedMetric(json: string | null | undefined) {
  if (!json) return null
  try {
    const parsed = advancedMetricSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
