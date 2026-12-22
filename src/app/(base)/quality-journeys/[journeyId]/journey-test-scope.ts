import type { readJourneyFinalReport } from '@/services/coordinator/journey-final-report'

export type Data = NonNullable<Awaited<ReturnType<typeof readJourneyFinalReport>>>
export type Attempt = Data['current']
type Scenario = Attempt['requirements'][number]['scenarios'][number]

// A retry can reuse a generated case from another cycle. Require the exact
// scenario revision and content, and where selected, the linked run case.
export function generatedCase(data: Data, attempt: Attempt, scenario: Scenario) {
  const run = scenario.run
  const cases = attempt.testRuns.find(r => r.testRunId === run?.testRunId)?.testRun.testCases
  const selected = run?.testCaseId ?? (cases?.length === 1 ? cases[0].testCaseId : undefined)
  const matches = data.generated.filter(
    g =>
      g.status === 'MATERIALIZED' &&
      g.testCaseId &&
      g.scenarioRevisionId === scenario.id &&
      g.scenarioContentHash === scenario.contentHash &&
      (selected ? g.testCaseId === selected : g.cycleId === attempt.cycleId),
  )
  if (matches.length !== 1) return
  return matches[0]
}

export function closingTests(data: Data) {
  const results = new Map<string, string>()
  const missing = new Set<string>()
  for (const requirement of data.current.requirements) {
    for (const scenario of requirement.scenarios) {
      const id = generatedCase(data, data.current, scenario)?.testCaseId
      if (!id) {
        missing.add(scenario.id)
        continue
      }
      const prior = results.get(id)
      results.set(id, prior && prior !== scenario.outcome ? 'UNVERIFIED' : scenario.outcome)
    }
  }
  const values = Array.from(results.values())
  const count = (outcome: string) => values.filter(v => v === outcome).length
  const unknown = count('UNVERIFIED') + missing.size
  const known = (n: number) => n || (!unknown && results.size ? 0 : null)
  return {
    generated: results.size || null,
    passed: known(count('PASSED')),
    failed: known(count('FAILED')),
    unverified: count('UNVERIFIED'),
    missing: missing.size,
    skipped: count('SKIPPED'),
    notRun: count('Not run'),
  }
}
