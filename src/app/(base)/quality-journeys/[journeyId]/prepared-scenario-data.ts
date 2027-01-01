import { automaticNativeDecision } from '@/services/coordinator/prepared-scenario-approval'
import { readModulePaths } from '@/services/shared/module-paths'
import { preparedIntentRelations, verifiedMappings } from '@/services/coordinator/prepared-approved-intent'
import { verifiedTargetPacket, currentReviewedGroup } from '@/services/coordinator/journey-suite-custody'
import { readSavedActionDisplays } from '@/services/test-case/saved-action-display'
import { safeActionText } from '@/lib/action-invocation-display'
import { withProjectScope } from '@/lib/project-scope'
import { z } from 'zod'

import type { getQualityJourneyAutomationContext } from '@/services/coordinator/quality-journey-automation-service'
import { assessJourneyExport } from '@/lib/runtime-capsule/journey-export-plan'
import { assessNativeJourneyCompatibility } from '@/lib/runtime-capsule/journey-native-plan'
import prisma from '@/config/db-config'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'

import type { PreparedScenario } from './prepared-scenario-flow'
import type { ScenarioFlowStep, ScenarioOperation } from './scenario-flow'

const namedValue = z.object({ type: z.string(), value: z.unknown().optional() })
const preparedManifest = z.object({
  kind: z.literal('PREPARED_RUNTIME_CAPSULE'),
  sourceScenarioRevisionId: z.string(),
  steps: z.array(
    z.object({
      stepId: z.string(),
      operation: z.object({ id: z.string(), version: z.string().optional() }),
      parameters: z.array(namedValue.extend({ name: z.string() })),
      testData: z.array(namedValue.extend({ key: z.string() })),
      locatorRequirements: z.array(
        z.object({
          parameterName: z.string(),
          locatorId: z.string().optional(),
          reviewedSelector: z.object({ selector: z.string() }).optional(),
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
  /pass(?:word|code)|secret|bearer|token|credential|authentication|authorization|cookie|storage.?state|api.?key|private.?key|one.?time.?code/i

function isConfidentialValue(name: string, type: string, value: unknown, sensitiveTarget: boolean) {
  if (confidential.test(name) || confidential.test(type) || (sensitiveTarget && /value|text|data/i.test(name)))
    return true
  return (
    typeof value === 'string' &&
    (value.length > 512 || /(?:bearer\s|(?:password|token|secret|api[_-]?key)[=:])/i.test(value))
  )
}

function safeUrl(value: string) {
  if (/^(?:\?|\/(?!\/)[^?#]*[?#])/.test(value)) return 'URL with private components'
  if (!/^(?:https?:)?\/\//i.test(value)) return JSON.stringify(value)
  try {
    const url = new URL(value, 'https://relative.invalid')
    return [url.username, url.password, url.search, url.hash].some(Boolean)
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
type SourceScenario = {
  scenarioRevisionId: string
  stableScenarioId: string
  behavioralIntentJson: string
  decisions?: Array<{
    id: string
    actor: string
    decision: string
    idempotencyKey?: string
    carriedFromDecisionId: string | null
  }>
}
type DisplayMaterialization = Pick<Materialization, 'status' | 'scenarioRevisionId'> & {
  preparationVerified?: boolean
  decisionId?: string
  preparedCapsule:
    (Pick<NonNullable<Materialization['preparedCapsule']>, 'id' | 'manifestJson'> & { capsuleHash?: string }) | null
}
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

const operationsByIdentity = new Map(
  defaultOperationDefinitions.map(operation => [`${operation.id}@${operation.version}`, operation]),
)

function preparedOperation(step: ManifestStep, expectedAction: string | undefined): ScenarioOperation {
  const { id, version } = step.operation
  const definition = version ? operationsByIdentity.get(`${id}@${version}`) : undefined
  const protectValue = sensitiveTarget(step) || confidential.test(expectedAction ?? '')
  const label = definition?.title ?? id
  return {
    stepId: step.stepId,
    operationId: id,
    version,
    title: label[0]?.toUpperCase() + label.slice(1),
    description: definition?.description,
    signature: definition?.inputs.map(({ name, type, required }) => ({ name, type, optional: !required })),
    inputs: [
      ...step.parameters.map(parameter => ({
        name: parameter.name,
        type: parameter.type,
        value: safeValue(parameter.name, parameter.type, parameter.value, protectValue),
      })),
      ...step.testData.map(data => ({
        name: data.key,
        type: data.type,
        source: 'Test data' as const,
        value: safeValue(data.key, data.type, data.value, protectValue),
      })),
      ...step.locatorRequirements.map(locator => ({
        name: locator.parameterName,
        type: 'locator',
        source: 'Locator' as const,
        value: locator.locatorId ?? (locator.reviewedSelector ? 'Reviewed runtime selector' : 'Resolved at runtime'),
      })),
    ],
  }
}

export function preparedScenarioData(materializations: DisplayMaterialization[], sourceScenarios: SourceScenario[]) {
  const sources = new Map(sourceScenarios.map(scenario => [scenario.scenarioRevisionId, scenario]))
  return materializations.flatMap(record => preparedScenarioFromRecord(record, sources))
}

function projectPreparedSteps(intent: z.infer<typeof scenarioIntent> | undefined, manifestSteps: ManifestStep[]) {
  const steps = new Map<string, ScenarioFlowStep>(
    intent?.steps.map(step => [step.stepId, { id: step.stepId, action: step.action, expected: step.expected }]),
  )
  const operations = manifestSteps.map(step => {
    const planned = steps.get(step.stepId)
    if (!planned) steps.set(step.stepId, { id: step.stepId, action: 'Prepared step', missingIntent: true })
    return preparedOperation(step, planned?.action)
  })

  return { steps: [...steps.values()], operations }
}

function readPreparedManifest(json: string, revisionId: string) {
  const manifest = preparedManifest.safeParse(parseRecord(json)).data
  return manifest?.sourceScenarioRevisionId === revisionId && manifest.steps.length ? manifest : null
}

function preparedScenarioFromRecord(
  record: DisplayMaterialization,
  sources: Map<string, SourceScenario>,
): PreparedScenario[] {
  if (record.status !== 'MATERIALIZED' || !record.preparedCapsule) return []
  const manifest = readPreparedManifest(record.preparedCapsule.manifestJson, record.scenarioRevisionId)
  if (!manifest) return []

  const scenario = sources.get(record.scenarioRevisionId)
  const intent = scenario ? scenarioIntent.safeParse(parseRecord(scenario.behavioralIntentJson)).data : undefined

  return [
    {
      capsuleId: record.preparedCapsule.id,
      ...(scenario?.decisions && {
        directApproval: scenario.decisions.some(
          d =>
            !automaticNativeDecision(d.idempotencyKey) &&
            d.id === record.decisionId &&
            d.actor === 'USER' &&
            d.decision === 'APPROVED' &&
            !d.carriedFromDecisionId,
        ),
      }),
      ...(record.preparedCapsule.capsuleHash ? { capsuleHash: record.preparedCapsule.capsuleHash } : {}),
      compatibility: assessNativeJourneyCompatibility(record.preparedCapsule.manifestJson),
      sourceExport: assessJourneyExport(record.preparedCapsule.manifestJson),
      title: intent?.title ?? scenario?.stableScenarioId ?? 'Prepared scenario',
      ...projectPreparedSteps(intent, manifest.steps),
    },
  ]
}

export async function readPreparedScenarioData(
  scope: { projectId: string; journeyId: string },
  materializations: DisplayMaterialization[],
) {
  if (!materializations.length) return []
  const sourceScenarios = await prisma.qualityJourneyScenarioRevision.findMany({
    where: {
      scenarioRevisionId: { in: [...new Set(materializations.map(record => record.scenarioRevisionId))] },
      portfolioRevision: { targetProjectId: scope.projectId, journeyId: scope.journeyId },
    },
    select: {
      scenarioRevisionId: true,
      stableScenarioId: true,
      behavioralIntentJson: true,
      decisions: {
        select: { id: true, actor: true, decision: true, idempotencyKey: true, carriedFromDecisionId: true },
      },
    },
  })
  const scenarios = preparedScenarioData(materializations, sourceScenarios)
  if (!scenarios.length) return scenarios
  const ids = materializations.flatMap(row =>
    row.preparationVerified && row.preparedCapsule ? [row.preparedCapsule.id] : [],
  )
  if (!ids.length) return scenarios
  const rows = await prisma.qualityJourneyAutomationMaterialization.findMany({
    where: { targetProjectId: scope.projectId, journeyId: scope.journeyId, preparedCapsule: { id: { in: ids } } },
    include: preparedIntentRelations,
  })
  const packets = rows.flatMap(row => {
    if (!row.preparedCapsule || !verifiedMappings(row)) return []
    const packet = verifiedTargetPacket(row.targetBindingAssociations[0]!.targetBinding)
    if (!packet || packet.targetProjectId !== scope.projectId) return []
    return [{ capsuleId: row.preparedCapsule.id, revisionId: row.scenarioRevisionId, packet }]
  })
  const actions = await readSavedActionDisplays(
    packets.flatMap(({ capsuleId, packet }) =>
      packet.testCase.steps.map(step => ({ id: capsuleId + ':' + step.order, invocationJson: step.invocationJson })),
    ),
    scope.projectId,
  )
  const paths = await readModulePaths(prisma, scope.projectId)
  const activeSuites = new Map<string, boolean>()
  for (const { capsuleId, revisionId, packet } of packets) {
    const scenario = scenarios.find(item => item.capsuleId === capsuleId)
    if (!scenario) continue
    const current = activeSuites.get(packet.suite.id) ?? (await currentReviewedGroup(prisma, packet))
    activeSuites.set(packet.suite.id, current)
    if (current)
      scenario.workspace = {
        path: (paths.get(packet.moduleId) ?? 'Module unavailable') + ' / ' + packet.suite.name,
        href:
          withProjectScope('/test-cases/' + encodeURIComponent(packet.testCase.id), scope.projectId) +
          '&capsule=' +
          encodeURIComponent(capsuleId),
        revisionId,
      }
    attachSavedActions(scenario, actions)
  }
  return scenarios
}

function attachSavedActions(scenario: PreparedScenario, actions: Awaited<ReturnType<typeof readSavedActionDisplays>>) {
  for (const [index, operation] of scenario.operations.entries()) {
    const action = actions[scenario.capsuleId + ':' + index] ?? null
    operation.frozen = !scenario.workspace
    operation.action = action
    const step = scenario.steps.find(item => item.id === operation.stepId)
    protectArguments(operation, step)
    if (step) {
      step.action = safeActionText(step.action, action)
      if (step.expected) step.expected = safeActionText(step.expected, action)
    }
  }
}

function protectArguments(operation: ScenarioOperation, step?: ScenarioFlowStep) {
  const { action } = operation
  if (!action?.resolved || action.withheld || confidential.test(step?.action ?? '')) {
    operation.inputs = operation.inputs.map(input => ({ ...input, value: 'Hidden value' }))
    if (action) {
      action.withheld = true
      action.parameters = action.parameters.map(input => ({ ...input, value: 'Hidden value' }))
    }
  }
}
