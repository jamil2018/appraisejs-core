import type { Prisma } from '@prisma/client'
import { hashRuntimeCapsuleValue as hash, parseCanonicalRuntimeCapsuleManifest } from '@/lib/runtime-capsule/contracts'
import { validateFrozenJourneySelection } from '@/lib/test-run/matching'
import { journeyReportSealInclude, readReportSeal } from '@/services/test-run/journey-report-seal'
import { digest } from './contracts'

// Only retained evidence. No repository inspection, file access, live case
// metadata or changes to execution state. Load complete links once per run.
const include = {
  ...journeyReportSealInclude,
  testCases: {
    select: { id: true, testRunId: true, testCaseId: true, testSuiteId: true, result: true, status: true },
    take: 257, // manifest contract permits at most 256. Extra links invalidate it.
  },
} satisfies Prisma.TestRunInclude
type Run = Prisma.TestRunGetPayload<{ include: typeof include }>
type Bound = { key: string; snapshot: string; receipt: string }

function completedReceipt(run: Run) {
  const attempt = run.runtimeCapsuleExecutionAttempt
  if (!attempt?.outputCompletedAt || run.runtimeCapsule?.integrityState !== 'ready') return
  // A completed run with a failing scenario closes both the attempt and
  // Journey binding as FAILED. The seal below still has to attest the result.
  const state = run.result === 'FAILED' ? 'FAILED' : 'COMPLETED'
  if (attempt.state !== state || run.qualityJourneyExecutionBinding?.status !== state) return
  return attempt.receiptHash
}

function verified(run: Run) {
  const receipt = completedReceipt(run)
  if (!receipt) return
  const seal = readReportSeal(run)
  if (!seal?.scenarios || !validateFrozenJourneySelection(run).ok) return
  const resources = comparableInputs(seal.capsule, receipt)
  if (resources)
    return { resources, scenarios: seal.scenarios, snapshot: seal.capsule.validationHash, receipt: seal.receiptHash }
}

function comparableInputs(capsule: NonNullable<Run['runtimeCapsule']>, receiptHash: string) {
  const { manifestJson, manifestHash, capsuleHash, validationHash } = capsule
  const manifest = parseCanonicalRuntimeCapsuleManifest(manifestJson)
  if (manifest.commandReceipt.hash !== receiptHash || hash({ ...manifest, manifestHash }) !== capsuleHash) return
  const source = manifest.source
  if (source.sourceHash !== validationHash || hash(source.snapshot) !== source.sourceHash) return
  // Frozen selection has been verified against every retained suite/case link.
  // Compare the complete input batch, excluding only the execution cycle ID.
  const { journey, ...inputs } = source.snapshot as Record<string, unknown>
  return hash({
    inputs,
    journey: { ...(journey as Record<string, unknown>), executionCycleId: null },
    definitions: manifest.stepDefinitions,
    extensions: manifest.extensions,
    invocations: manifest.rootInvocations,
    scripts: manifest.files.filter(f => f.role === 'native-script'),
  })
}

function collect(run: Run, bindings: Map<string, Bound>) {
  const evidence = verified(run)
  if (!evidence) return
  const { resources, scenarios, snapshot, receipt } = evidence
  for (const row of run.testCases) {
    const member = scenarios.find(s => s.testCaseId === row.testCaseId)
    if (!member || member.result !== row.result || row.status !== 'COMPLETED') continue
    const key = digest(resources, member.scenarioRevisionId, row.testSuiteId, row.testCaseId)
    bindings.set(row.id, { key, snapshot, receipt })
  }
}

export async function frozenResults(db: Prisma.TransactionClient, targetProjectId: string, ids: string[]) {
  const bindings = new Map<string, Bound>()
  if (!ids.length) return bindings
  const runs = await db.testRun.findMany({
    where: {
      targetProjectId,
      id: { in: [...new Set(ids)] },
      intent: 'QUALITY_JOURNEY',
      qualityJourneyExecutionEvidence: { isNot: null },
    },
    include,
  })
  for (const run of runs) {
    try {
      collect(run, bindings)
    } catch {
      // Invalid legacy JSON or incomplete evidence must never supply a comparison key.
      continue
    }
  }
  return bindings
}
