import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey'
import { exactReviewedScenarioRevision } from './prepared-scenario-approval'
import { designProof } from './journey-design-gates'
import type { TriageInput } from './quality-journey-triage-input'

const member = z.object({
  preparedCapsuleId: z.string().min(1),
  testCaseId: z.string().min(1),
  scenarioRevisionId: z.string().min(1),
  scenarioContentHash: z.string().min(1),
  nativeTarget: z.unknown().optional(),
})

// Single-case receipts reference their case through the prepared capsule. Resolve
// it only for this prompt, never changing the hash of an existing assignment.
export async function withVerifiedHeadingCases(
  input: TriageInput,
  client: Prisma.TransactionClient,
): Promise<TriageInput> {
  const candidates = input.scenarios.filter(s => JSON.stringify(s.assertionSteps) === '[[1],[3,4]]')
  if (!candidates.length) return input
  const cycle = await client.qualityJourneyExecutionCycle.findFirst({
    where: {
      id: input.executionCycleId,
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: input.cycleId,
      status: 'COMPLETED',
      browserEngine: 'CHROMIUM',
    },
    select: { preparedCapsulesJson: true, preparedCapsulesHash: true },
  })
  if (!cycle) return input
  const raw = JSON.parse(cycle.preparedCapsulesJson)
  if (hash(raw) !== cycle.preparedCapsulesHash) return input
  const parsed = z.array(member).safeParse(raw)
  if (!parsed.success) return input
  const byId = new Map(parsed.data.map(c => [c.preparedCapsuleId, c]))
  if (byId.size !== parsed.data.length) return input
  const rows = await client.qualityJourneyScenarioRevision.findMany({
    where: {
      scenarioRevisionId: { in: candidates.map(s => s.revisionId) },
      portfolioRevision: { journeyId: input.journeyId, targetProjectId: input.targetProjectId },
    },
  })
  const eligible = new Map<string, string>()
  for (const row of rows) {
    const scenario = exactReviewedScenarioRevision(row)
    const pin = scenario && designProof(scenario)
    const frozen = candidates.find(s => s.revisionId === row.scenarioRevisionId)
    if (
      !scenario ||
      !pin ||
      pin.publicDataHash ||
      pin.searchSetup ||
      !frozen ||
      row.contentHash !== frozen.contentHash ||
      hash(frozen.intent) !== hash(scenario.behavioralIntent) ||
      !matchesRootInspection(scenario.behavioralIntent.steps, pin.operations)
    )
      continue
    eligible.set(row.scenarioRevisionId, row.contentHash)
  }
  return {
    ...input,
    runs: input.runs.map(run => {
      const id = run.preparedCapsuleId ?? run.evidence.preparedCapsuleId
      const capsule = typeof id === 'string' && byId.get(id)
      if (
        !capsule ||
        capsule.nativeTarget !== undefined ||
        capsule.scenarioRevisionId !== run.scenarioRevisionId ||
        capsule.scenarioContentHash !== eligible.get(run.scenarioRevisionId) ||
        run.evidence.preparedCapsulesHash !== cycle.preparedCapsulesHash ||
        (run.testCaseId !== undefined && run.testCaseId !== capsule.testCaseId)
      )
        return run
      return { ...run, verifiedHeadingCaseId: capsule.testCaseId }
    }),
  }
}

function matchesRootInspection(steps: { action: string; expected: string }[], operations: string[][]) {
  const expected = /^Find “(.+)” on the page$/.exec(steps[1]?.action ?? '')?.[1]
  return (
    !!expected &&
    steps.length === 2 &&
    steps[0].action === 'Open / as a visitor' &&
    steps[0].expected === 'The browser reaches /.' &&
    steps[1].expected === `“${expected}” is visible.` &&
    JSON.stringify(operations) ===
      JSON.stringify([
        ['browser.navigation.goto', 'browser.navigation.assertion.assert.url.route.equals'],
        [
          'browser.synchronization.wait.for.element.state',
          'browser.assertions.visible',
          'browser.text.assertion.assert.element.equals.text',
        ],
      ])
  )
}
