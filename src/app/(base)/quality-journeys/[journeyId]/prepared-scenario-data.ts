import { z } from 'zod'

import type { getQualityJourneyAutomationContext } from '@/services/coordinator/quality-journey-automation-service'
import type { getQualityJourneyScenarioPortfolio } from '@/services/coordinator/quality-journey-scenario-service'

import type { PreparedScenario } from './prepared-scenario-flow'

const namedValue = z.object({ type: z.string(), value: z.unknown() })
const preparedManifest = z.object({
  kind: z.literal('PREPARED_RUNTIME_CAPSULE'),
  sourceScenarioRevisionId: z.string(),
  steps: z.array(
    z.object({
      stepId: z.string(),
      operation: z.object({ id: z.string() }),
      parameters: z.array(namedValue.extend({ name: z.string() })),
      testData: z.array(namedValue.extend({ key: z.string() })),
      locatorRequirements: z.array(
        z.object({
          parameterName: z.string(),
          locatorId: z.string().optional(),
          runtimeParameter: z.boolean().optional(),
        }),
      ),
    }),
  ),
})
const scenarioIntent = z.object({
  title: z.string(),
  steps: z.array(z.object({ stepId: z.string(), action: z.string(), expected: z.string() })),
})

function parseRecord(json: string) {
  try {
    return JSON.parse(json) as unknown
  } catch {
    return null
  }
}

const confidential =
  /pass(?:word|code)|secret|bearer|token|credential|authorization|cookie|storage.?state|api.?key|private.?key|one.?time.?code/i

function isConfidentialValue(name: string, type: string, value: unknown, sensitiveTarget: boolean) {
  if (confidential.test(name) || confidential.test(type) || (sensitiveTarget && /value|text|data/i.test(name)))
    return true
  return (
    typeof value === 'string' &&
    (value.length > 512 || /(?:bearer\s|(?:password|token|secret|api[_-]?key)[=:])/i.test(value))
  )
}

function safeUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return JSON.stringify(value)
  try {
    const url = new URL(value)
    return url.username || url.password || url.search || url.hash
      ? 'URL with private components'
      : JSON.stringify(value)
  } catch {
    return 'Invalid URL'
  }
}

function safeValue(name: string, type: string, value: unknown, sensitiveTarget: boolean) {
  if (isConfidentialValue(name, type, value, sensitiveTarget)) return 'Hidden value'
  if (value === undefined) return 'Resolved at runtime'
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value)
  // Structured values may carry credential references or provider data. Avoid serializing them into the client.
  return typeof value === 'string' ? safeUrl(value) : 'Structured input'
}

type Materialization = Awaited<ReturnType<typeof getQualityJourneyAutomationContext>>['materializations'][number]
type Portfolio = NonNullable<Awaited<ReturnType<typeof getQualityJourneyScenarioPortfolio>>['portfolio']>
type ManifestStep = z.infer<typeof preparedManifest>['steps'][number]

function sensitiveTarget(operation: ManifestStep) {
  return (
    operation.parameters.some(
      parameter =>
        /locator|target|selector|element/i.test(parameter.name) &&
        typeof parameter.value === 'string' &&
        confidential.test(parameter.value),
    ) ||
    operation.locatorRequirements.some(
      locator => confidential.test(locator.parameterName) || confidential.test(locator.locatorId ?? ''),
    )
  )
}

function operationInputs(operation: ManifestStep) {
  const protectValue = sensitiveTarget(operation)
  return Object.fromEntries([
    ...operation.parameters.map(parameter => [
      parameter.name,
      safeValue(parameter.name, parameter.type, parameter.value, protectValue),
    ]),
    ...operation.testData.map(data => [
      `Test data · ${data.key}`,
      safeValue(data.key, data.type, data.value, protectValue),
    ]),
    ...operation.locatorRequirements.map(locator => [
      `Locator · ${locator.parameterName}`,
      locator.locatorId ?? 'Resolved at runtime',
    ]),
  ])
}

function appendOperation(
  steps: Map<string, PreparedScenario['steps'][number]>,
  source: Map<string, { stepId: string; action: string; expected: string }>,
  operation: ManifestStep,
) {
  let step = steps.get(operation.stepId)
  if (!step) {
    const planned = source.get(operation.stepId)
    step = {
      stepId: operation.stepId,
      title: planned?.action ?? 'Prepared step',
      expected: planned?.expected,
      operations: [],
    }
    steps.set(operation.stepId, step)
  }
  step.operations.push({ operationId: operation.operation.id, inputs: operationInputs(operation) })
}

function scenarioDetails(record: Materialization, scenarios: Map<string, Portfolio['scenarios'][number]>) {
  const scenario = scenarios.get(record.scenarioRevisionId)
  const intent = scenario ? scenarioIntent.safeParse(parseRecord(scenario.behavioralIntentJson)).data : undefined
  return {
    title: intent?.title ?? scenario?.stableScenarioId ?? 'Prepared scenario',
    source: new Map(intent?.steps.map(step => [step.stepId, step])),
  }
}

export function preparedScenarioData(
  materializations: Materialization[],
  portfolio: Portfolio | null,
): PreparedScenario[] {
  const scenarios = new Map(portfolio?.scenarios.map(scenario => [scenario.scenarioRevisionId, scenario]))
  return materializations.flatMap(record => preparedScenarioFromRecord(record, scenarios))
}

function preparedScenarioFromRecord(
  record: Materialization,
  scenarios: Map<string, Portfolio['scenarios'][number]>,
): PreparedScenario[] {
  if (record.status !== 'MATERIALIZED' || !record.preparedCapsule) return []
  const manifest = preparedManifest.safeParse(parseRecord(record.preparedCapsule.manifestJson)).data
  if (manifest?.sourceScenarioRevisionId !== record.scenarioRevisionId || !manifest.steps.length) return []
  const { title, source } = scenarioDetails(record, scenarios)
  const steps = new Map<string, PreparedScenario['steps'][number]>()
  for (const operation of manifest.steps) appendOperation(steps, source, operation)
  return [
    {
      scenarioRevisionId: record.scenarioRevisionId,
      title,
      steps: [...steps.values()],
    },
  ]
}
