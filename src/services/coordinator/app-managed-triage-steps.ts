import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { publicTerm } from '../../../packages/cucumber-runtime/src/verified-navigation'
import { readDesignPin } from '@/lib/quality-journey/designer-pin'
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

const publicValue = z.string().min(1).max(80).refine(publicTerm)
const comparisonSchema = z
  .object({
    caseId: z.string(),
    index: z.number().int().nonnegative(),
    rule: z
      .object({ source: z.literal('public'), variant: z.string(), first: z.boolean(), articlesOnly: z.boolean() })
      .passthrough(),
    region: z.enum(['main', 'header']),
    query: publicValue,
    expected: publicValue,
    actual: publicValue,
    check: z.enum(['field', 'empty', 'suggestion']),
  })
  .strict()

// Only accept the exact public rule, case, operation and successful comparison sealed by this run.
function comparison(value: unknown, caseId: string | undefined, index: number, operation: string, pin?: string) {
  const parsed = comparisonSchema.safeParse(value)
  if (!parsed.success || !pin) return
  const data = parsed.data
  if (data.caseId !== caseId || data.index !== index || hashCanonical(['public-record/v1', null, data.rule]) !== pin)
    return
  const field = data.check === 'field'
  if (
    operation !== (field ? 'browser.assertions.value' : 'browser.text.assertion.assert.element.equals.text') ||
    data.actual !== (field ? data.query : data.expected)
  )
    return
  return { ...data, queryLength: data.query.length }
}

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
    const caseId = input.runs.find(
      r => r.testRunId === testRunId && r.scenarioRevisionId === scenarioRevisionId,
    )?.testCaseId
    const verifiedDesign = readDesignPin(
      revisions.find(r => r.scenarioRevisionId === scenarioRevisionId)?.enrichmentJson ?? '',
    )
    return {
      testRunId,
      scenarioRevisionId,
      steps: steps.map(({ name, status, publicComparison }, reportStepIndex) => {
        const step = { reportStepIndex, name, status }
        const source = prepared.length === steps.length ? prepared[reportStepIndex] : undefined
        const intent = approved.data?.find(s => s.stepId === source?.stepId)
        const runtimeComparison =
          source &&
          status === 'passed' &&
          comparison(publicComparison, caseId, reportStepIndex, source.operation.id, verifiedDesign?.publicDataHash)
        if (runtimeComparison) return { ...step, runtimeComparison }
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
