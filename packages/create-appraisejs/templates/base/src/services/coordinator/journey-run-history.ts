import { hashRuntimeCapsuleValue, parseCanonicalRuntimeCapsuleManifest } from '@/lib/runtime-capsule/contracts'

type Capsule = { manifestJson: string; manifestHash: string; targetProjectId: string }
type RunRecord = {
  result: string
  status: string
  browserEngine: string
  reports: { id: string }[]
  runId: string
  runtimeCapsule: Capsule | null
  runtimeCapsuleExecutionAttempt: { startedAt: Date | null; completedAt: Date | null; state: string } | null
}

export function testFiles(run: RunRecord, projectId: string) {
  const capsule = run.runtimeCapsule
  if (!capsule || capsule.targetProjectId !== projectId) return null
  try {
    const manifest = parseCanonicalRuntimeCapsuleManifest(capsule.manifestJson)
    if (
      manifest.projectId !== projectId ||
      manifest.runId !== run.runId ||
      hashRuntimeCapsuleValue(manifest) !== capsule.manifestHash
    )
      return null
    return manifest.files.filter(f => ['feature', 'binding', 'native-script'].includes(f.role))
  } catch {
    return null
  }
}

export function elapsed(start?: Date | null, end?: Date | null) {
  if (!start || !end) return null
  const ms = end.getTime() - start.getTime()
  return ms >= 0 ? ms : null
}

type Cycle = {
  id: string
  startedAt: Date
  predecessorExecutionCycleId: string | null
  testRuns: { testRunId: string; testRun: RunRecord }[]
}

function totals(runs: RunRecord[]) {
  const attempts = runs.map(r => r.runtimeCapsuleExecutionAttempt)
  const starts = attempts.flatMap(a => (a?.startedAt ? [a.startedAt.getTime()] : []))
  const durations = attempts.map(a => elapsed(a?.startedAt, a?.completedAt))
  const complete = runs.length > 0 && durations.every(n => n !== null)
  return {
    started: starts.length,
    summedMs: complete ? durations.reduce((a, b) => a + b, 0) : null,
    spanMs: complete ? Math.max(...attempts.map(a => a!.completedAt!.getTime())) - Math.min(...starts) : null,
  }
}

// Count each TestRun once, including grouped scenarios. Only a persisted
// predecessor identifies a retry. Preparation alone is not an invocation.
export function sequence<T extends Cycle>(cycles: T[], projectId: string) {
  const seen = new Set<string>()
  const sorted = [...cycles].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
  const numbers = new Map(sorted.map((c, i) => [c.id, i + 1]))
  const history = sorted.map((cycle, index) => {
    const records = cycle.testRuns
      .filter(r => {
        if (seen.has(r.testRunId)) return false
        seen.add(r.testRunId)
        return true
      })
      .map(({ testRunId, testRun }) => ({ testRunId, testRun, files: testFiles(testRun, projectId) }))
    const source = cycle.predecessorExecutionCycleId
    return { cycle, number: index + 1, source: source ? numbers.get(source) : undefined, records }
  })
  const records = history.flatMap(c => c.records)
  const files = records.flatMap(r => r.files ?? [])
  const versions = Array.from(new Map(files.map(f => [f.path + '@' + f.hash, f])).values())
  return {
    history,
    ...totals(records.map(r => r.testRun)),
    count: records.length,
    retries: history.filter(c => c.source && c.records.some(r => r.testRun.runtimeCapsuleExecutionAttempt?.startedAt))
      .length,
    fileVersions: versions.length,
    roles: versions.map(f => f.role),
    missingManifests: records.filter(r => !r.files).length,
  }
}
