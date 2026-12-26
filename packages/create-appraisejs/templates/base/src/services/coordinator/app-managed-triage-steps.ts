import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey'
import { designPinSchema } from '@/lib/quality-journey/designer-pin'
import { reviewSealedRuns } from './app-managed-operator-triage'
import type { readAppManagedTriageEvidence } from './app-managed-triage-evidence'
import type { TriageInput } from './quality-journey-triage-input'

const manifestSchema = z.object({
  sourceScenarioRevisionId: z.string(),
  steps: z.array(
    z.object({
      stepId: z.string(),
      operation: z.object({ id: z.string() }),
      parameters: z.array(z.object({ name: z.string(), value: z.unknown() })),
    }),
  ),
})
const approvedStepsSchema = z.array(z.object({ stepId: z.string(), action: z.string(), expected: z.string() }))

// Only checks that pass when the page has exactly this value.
const comparisons: Record<string, string> = {
  'browser.text.assertion.assert.element.equals.text': 'elementText',
  'browser.navigation.assertion.assert.url.route.equals': 'route',
  'browser.browser.assertion.assert.full.url': 'expected',
  'browser.browser.assertion.assert.page.title': 'expected',
}
type PreparedStep = z.infer<typeof manifestSchema>['steps'][number]

function comparedValue(step: PreparedStep, expected: string) {
  if (step.parameters.some(p => p.name === 'shouldEqual' && p.value !== true)) return
  const value = step.parameters.find(p => p.name === comparisons[step.operation.id])?.value
  return typeof value === 'string' && value.trim() && expected.includes(value) ? value : undefined
}

/** Reads the prepared steps that ran, or nothing if they no longer match their frozen hash or scenario. */
function preparedSteps(
  capsule: { manifestJson: string; manifestHash: string } | undefined,
  scenarioRevisionId: string,
) {
  if (!capsule) return []
  try {
    const value: unknown = JSON.parse(capsule.manifestJson)
    if (hash(value) !== capsule.manifestHash) return []
    const manifest = manifestSchema.parse(value)
    return manifest.sourceScenarioRevisionId === scenarioRevisionId ? manifest.steps : []
  } catch {
    return []
  }
}

function hasVerifiedDesign(enrichmentJson: string | undefined) {
  try {
    const note = JSON.parse(enrichmentJson ?? '{}').feasibilityNotes?.[0]
    return designPinSchema.safeParse(JSON.parse(note)).success
  } catch {
    return false
  }
}

/**
 * The Cucumber report names each assertion but not the value it compared, so a
 * reviewer cannot tell from the report alone that a passing step checked the
 * approved text. Add that value only where the approved step already states it.
 * Selectors, inputs and values selected at run time are never sent.
 */
export async function readReportedSteps(
  input: TriageInput,
  artifacts: Awaited<ReturnType<typeof readAppManagedTriageEvidence>>,
  client: PrismaClient,
) {
  const scope = { journeyId: input.journeyId, targetProjectId: input.targetProjectId }
  const capsuleIds = new Map(
    input.runs.map(run => [run.scenarioRevisionId, String(run.preparedCapsuleId ?? run.evidence.preparedCapsuleId)]),
  )
  const [capsules, revisions] = await Promise.all([
    client.qualityJourneyPreparedRuntimeCapsule.findMany({
      where: { ...scope, id: { in: [...capsuleIds.values()] } },
      select: { id: true, manifestJson: true, manifestHash: true },
    }),
    client.qualityJourneyScenarioRevision.findMany({
      where: { scenarioRevisionId: { in: [...capsuleIds.keys()] }, portfolioRevision: scope },
      select: { scenarioRevisionId: true, enrichmentJson: true },
    }),
  ])
  return reviewSealedRuns(input, artifacts).map(({ testRunId, scenarioRevisionId, steps }) => {
    const prepared = preparedSteps(
      capsules.find(c => c.id === capsuleIds.get(scenarioRevisionId)),
      scenarioRevisionId,
    )
    const approved = approvedStepsSchema.safeParse(
      input.scenarios.find(s => s.revisionId === scenarioRevisionId)?.intent.steps,
    )
    const verifiedDesign = hasVerifiedDesign(
      revisions.find(r => r.scenarioRevisionId === scenarioRevisionId)?.enrichmentJson,
    )
    return {
      testRunId,
      scenarioRevisionId,
      steps: steps.map(({ name, status }, reportStepIndex) => {
        const step = { reportStepIndex, name, status }
        const source = prepared.length === steps.length ? prepared[reportStepIndex] : undefined
        const intent = approved.data?.find(s => s.stepId === source?.stepId)
        const comparedWith = source && intent && comparedValue(source, intent.expected)
        if (!comparedWith) return step
        return {
          ...step,
          comparedWith,
          // The browser design refuses a click or typing check whose expected text is already on the page.
          ...(verifiedDesign && /^(?:Click|Type) /.test(intent.action) && { absentBeforeAction: true as const }),
        }
      }),
    }
  })
}
