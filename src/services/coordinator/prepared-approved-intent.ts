import { currentReviewedGroup, verifiedTargetPacket } from './journey-suite-custody'
import { completedRerunContext } from './journey-rerun-discovery'
import { designProof, matchesDesignMapping } from './journey-design-gates'
import { assertDesignMappings } from './journey-design-gates-service'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson as canonical } from '@/lib/catalog-contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import {
  computeStepReferenceHash,
  stepDefinitionSchema,
  stepInvocationSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import {
  automationScenarioMaterializationSchema,
  automationTargetBindingSchema,
  preparedRuntimeCapsuleSchema,
} from '@/lib/quality-journey/automation-contracts'
import { assertApprovedBrowserAssertions } from '@/lib/quality-journey/approved-browser-assertions'
import { ServiceError } from '@/services/shared/errors'
import { exactReviewedScenarioRevision, verifiedApprovalChain } from './prepared-scenario-approval'

const preparationNeedsReview =
  'This preparation cannot be verified against the approved steps. Prepare it again from scenario review.'

export const preparedIntentRelations = {
  preparedCapsule: true,
  scenarioRevision: true,
  decision: {
    select: { id: true, contentHash: true, scenarioRevisionId: true, portfolioRevisionId: true, decision: true },
  },
  portfolioRevision: {
    select: {
      id: true,
      journeyId: true,
      targetProjectId: true,
      artifactRevisionId: true,
      contentHash: true,
      discoveryRevisionId: true,
    },
  },
  artifact: {
    select: { journeyId: true, targetProjectId: true, cycleId: true, contentHash: true, artifactJson: true },
  },
  targetBindingAssociations: {
    select: {
      targetBinding: {
        select: {
          targetProjectId: true,
          testCaseId: true,
          suiteId: true,
          bindingJson: true,
          semanticHash: true,
          suiteHash: true,
          testCaseHash: true,
          stepHash: true,
        },
      },
    },
  },
} as const satisfies Prisma.QualityJourneyAutomationMaterializationInclude

type Materialization = Prisma.QualityJourneyAutomationMaterializationGetPayload<{
  include: typeof preparedIntentRelations
}>
type Db = Prisma.TransactionClient
type Scope = { journeyId: string; targetProjectId: string }
type Frozen = { preparedCapsuleId: string; capsuleHash: string; manifestHash: string; manifestJson?: string }
type Selection =
  | { ids: readonly string[]; frozen?: readonly Frozen[]; predecessorExecutionCycleId?: string | null }
  | { preparedCapsulesJson: string; preparedCapsulesHash: string; predecessorExecutionCycleId: string | null }

const stepSchema = automationScenarioMaterializationSchema.shape.steps.element
const intentManifest = z
  .object({
    schemaVersion: z.literal('appraise.quality-journey/v1'),
    kind: z.literal('PREPARED_RUNTIME_CAPSULE'),
    materializationId: z.string(),
    sourceScenarioRevisionId: z.string(),
    sourceScenarioContentHash: z.string(),
    suiteId: z.string(),
    testCaseId: z.string(),
    steps: z
      .array(
        stepSchema
          .omit({ sourceScenarioStepId: true, stepDefinition: true })
          .extend({
            stepId: stepSchema.shape.sourceScenarioStepId,
            definition: stepSchema.shape.stepDefinition,
          })
          .strict(),
      )
      .min(1)
      .max(128),
  })
  .passthrough()

const selectionSchema = z.array(
  z.object({
    preparedCapsuleId: z.string(),
    capsuleHash: z.string(),
    manifestHash: z.string(),
    manifestJson: z.string().optional(),
  }),
)

function sameScope(left: Scope & { cycleId: string }, right: Scope & { cycleId: string }) {
  return (
    left.journeyId === right.journeyId &&
    left.targetProjectId === right.targetProjectId &&
    left.cycleId === right.cycleId
  )
}

function matchesApprovedRevision(row: Materialization) {
  const { scenarioRevision: scenario, decision, portfolioRevision: portfolio } = row
  return [
    [portfolio.journeyId, row.journeyId],
    [portfolio.targetProjectId, row.targetProjectId],
    [portfolio.id, row.portfolioRecordId],
    [portfolio.artifactRevisionId, row.portfolioRevisionId],
    [portfolio.contentHash, row.portfolioContentHash],
    [scenario.portfolioRevisionId, portfolio.id],
    [scenario.scenarioRevisionId, row.scenarioRevisionId],
    [scenario.contentHash, row.scenarioContentHash],
    [decision.portfolioRevisionId, portfolio.id],
    [decision.scenarioRevisionId, scenario.scenarioRevisionId],
    [decision.decision, 'APPROVED'],
    [decision.id, row.decisionId],
    [decision.contentHash, row.decisionHash],
  ].every(([actual, expected]) => actual === expected)
}

function matchesManifest(row: Materialization, manifest: z.infer<typeof intentManifest>) {
  return (
    manifest.materializationId === row.id &&
    manifest.sourceScenarioRevisionId === row.scenarioRevisionId &&
    manifest.sourceScenarioContentHash === row.scenarioContentHash &&
    manifest.suiteId === row.suiteId &&
    manifest.testCaseId === row.testCaseId
  )
}

type Mapping = z.infer<typeof stepSchema>
function matchesInvocation(mapping: Mapping, step: { invocationJson: string; order: number }, index: number) {
  if (step.order !== index) return false
  const invocation = stepInvocationSchema.parse(JSON.parse(step.invocationJson))
  const inputs = Object.fromEntries([
    ...mapping.parameters.map(input => [input.name, input.value]),
    ...mapping.testData.map(input => [input.key, input.value]),
    ...mapping.locatorRequirements.map(input => [input.parameterName, input.locatorId ?? input.requirementId]),
  ])
  const operation = defaultOperationDefinitions.find(
    candidate => candidate.id === mapping.operation.id && candidate.version === mapping.operation.version,
  )
  return (
    operation &&
    canonical(operation.handler) === canonical(mapping.operation.handler) &&
    canonical(invocation.step) === canonical(mapping.stepDefinition) &&
    canonical(invocation.inputs) === canonical(inputs)
  )
}

function matchesFrozenInvocations(row: Materialization, mappings: Mapping[]) {
  const [association, duplicate] = row.targetBindingAssociations
  const target = association?.targetBinding
  if (!target || duplicate) return false
  const packet = automationTargetBindingSchema.parse(JSON.parse(target.bindingJson))
  const matchesTarget = [
    [target.targetProjectId, row.targetProjectId],
    [target.testCaseId, row.testCaseId],
    [target.suiteId, row.suiteId],
    [packet.targetProjectId, target.targetProjectId],
    [packet.testCase.id, target.testCaseId],
    [packet.suite.id, target.suiteId],
    [packet.testCase.steps.length, mappings.length],
  ].every(([actual, expected]) => actual === expected)
  return matchesTarget && packet.testCase.steps.every((step, index) => matchesInvocation(mappings[index]!, step, index))
}

function matchingArtifact(row: Materialization, manifest: z.infer<typeof intentManifest>) {
  const body = {
    ...manifest,
    decision: { id: row.decisionId, contentHash: row.decisionHash },
    portfolioRevisionId: row.portfolioRevisionId,
    portfolioHash: row.portfolioContentHash,
  }
  return (
    sameScope(row, row.artifact) &&
    canonical(body) === row.artifactJson &&
    row.artifactJson === row.artifact.artifactJson &&
    hash(body) === row.artifact.contentHash
  )
}

function currentCapsule(row: Materialization) {
  const capsule = row.preparedCapsule
  return row.status === 'MATERIALIZED' &&
    capsule?.status === 'PREPARED' &&
    sameScope(row, capsule) &&
    capsule.materializationId === row.id &&
    capsule.inputHash === row.inputHash
    ? capsule
    : null
}

function manifestMatchesCapsule(
  row: Materialization,
  capsule: NonNullable<Materialization['preparedCapsule']>,
  manifest: z.infer<typeof intentManifest>,
) {
  const identity = preparedRuntimeCapsuleSchema.parse({
    schemaVersion: manifest.schemaVersion,
    capsuleId: capsule.id,
    journeyId: row.journeyId,
    targetProjectId: row.targetProjectId,
    cycleId: row.cycleId,
    materializationId: row.id,
    inputHash: row.inputHash,
    manifestHash: capsule.manifestHash,
    status: capsule.status,
  })
  return (
    matchesManifest(row, manifest) &&
    matchingArtifact(row, manifest) &&
    hash(manifest) === capsule.manifestHash &&
    hash(identity) === capsule.capsuleHash
  )
}

/** Legacy and imported rows qualify only if the frozen approval and actual prepared invocations can be reconstructed. */
export function verifiedMappings(row: Materialization) {
  const capsule = currentCapsule(row)
  if (!capsule || !matchesApprovedRevision(row)) return null
  try {
    const manifest = intentManifest.parse(JSON.parse(capsule.manifestJson))
    const scenario = exactReviewedScenarioRevision(row.scenarioRevision)
    if (!scenario || !manifestMatchesCapsule(row, capsule, manifest)) return null
    const mappings = manifest.steps.map(({ stepId, definition, ...step }) => ({
      ...step,
      sourceScenarioStepId: stepId,
      stepDefinition: definition,
    }))
    if (designProof(scenario)) {
      if (!matchesDesignMapping(scenario, { scenarioRevisionId: scenario.scenarioRevisionId, steps: mappings }))
        return null
    } else assertApprovedBrowserAssertions(scenario.behavioralIntent.steps, mappings)
    return matchesFrozenInvocations(row, mappings) ? mappings : null
  } catch {
    return null
  }
}

export function hasVerifiedPreparedIntent(row: Materialization) {
  return Boolean(verifiedMappings(row))
}

async function currentDefinitionBindingsMatch(mappings: Mapping[], tx: Db) {
  const refs = new Map(
    mappings.map(mapping => [`${mapping.stepDefinition.id}:${mapping.stepDefinition.version}`, mapping.stepDefinition]),
  )
  const rows = await tx.stepDefinition.findMany({
    where: { status: 'ready', OR: [...refs.values()].map(({ id, version }) => ({ id, version })) },
    select: { id: true, version: true, definitionJson: true },
  })
  if (rows.length !== refs.size) return false
  const definitions = new Map(
    rows.map(row => [`${row.id}:${row.version}`, stepDefinitionSchema.parse(JSON.parse(row.definitionJson))]),
  )
  return mappings.every(mapping => {
    const definition = definitions.get(`${mapping.stepDefinition.id}:${mapping.stepDefinition.version}`)
    return (
      definition &&
      computeStepReferenceHash(definition) === mapping.stepDefinition.definitionHash &&
      definition.execution.kind === 'operation' &&
      definition.execution.handlerId === mapping.operation.handler.id &&
      definition.execution.handlerVersion === mapping.operation.handler.version
    )
  })
}

function selectedCapsules(source: Selection) {
  if ('ids' in source) return source
  const raw: unknown = JSON.parse(source.preparedCapsulesJson)
  if (hash(raw) !== source.preparedCapsulesHash) throw new Error('Invalid frozen preparation')
  const frozen = selectionSchema.parse(raw)
  return { ids: frozen.map(item => item.preparedCapsuleId), frozen }
}

async function currentGroupMatches(row: Materialization, tx: Db, verifiedGroups: Set<string>, frozenRerun: boolean) {
  const target = row.targetBindingAssociations[0]!.targetBinding
  const packet = automationTargetBindingSchema.parse(JSON.parse(target.bindingJson))
  if (packet.suite.id.startsWith('qja_suite-group-v1_') !== Boolean(packet.suite.membership)) return false
  if (!verifiedTargetPacket(target)) return false
  if (!verifiedGroups.has(target.suiteHash)) {
    if (!(await currentReviewedGroup(tx, packet, frozenRerun ? 'frozen-rerun' : 'current'))) return false
    verifiedGroups.add(target.suiteHash)
  }

  return true
}

/** This is mandatory Run authority, independent of a pinned optional Journey stage. */
export async function assertVerifiedPreparedIntent(scope: Scope, source: Selection, tx: Db) {
  const conflict = () => new ServiceError(preparationNeedsReview, 'CONFLICT', 409)
  let selection: ReturnType<typeof selectedCapsules>
  try {
    selection = selectedCapsules(source)
  } catch {
    throw conflict()
  }
  const { ids, frozen } = selection
  if (!ids.length || new Set(ids).size !== ids.length) throw conflict()
  const rows = await tx.qualityJourneyAutomationMaterialization.findMany({
    where: {
      journeyId: scope.journeyId,
      targetProjectId: scope.targetProjectId,
      artifact: { is: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId } },
      preparedCapsule: { id: { in: [...ids] } },
    },
    include: preparedIntentRelations,
  })
  if (rows.length !== ids.length) throw conflict()
  const approved: Parameters<typeof assertDesignMappings>[1] = []
  const compiled: Parameters<typeof assertDesignMappings>[2] = []
  const verifiedGroups = new Set<string>()
  const frozenRerun = Boolean(source.predecessorExecutionCycleId && frozen)
  for (const row of rows) {
    const mappings = verifiedMappings(row)
    if (
      !mappings ||
      !matchesFrozenCapsule(row, frozen) ||
      !(await verifiedApprovalChain(tx, scope, row.decisionId)) ||
      !(await currentDefinitionBindingsMatch(mappings, tx))
    )
      throw conflict()
    if (!(await currentGroupMatches(row, tx, verifiedGroups, frozenRerun))) throw conflict()
    const scenario = exactReviewedScenarioRevision(row.scenarioRevision)
    if (!scenario) throw conflict()
    if (designProof(scenario)) {
      approved.push(scenario)
      compiled.push({ scenarioRevisionId: scenario.scenarioRevisionId, steps: mappings })
    }
  }
  if (approved.length) {
    const { discoveryRevisionId } = rows[0].portfolioRevision
    if (
      approved.length !== rows.length ||
      rows.some(row => row.portfolioRevision.discoveryRevisionId !== discoveryRevisionId)
    )
      throw conflict()
    await assertDesignMappings(
      { ...scope, discoveryRevisionId, verifyRetry: completedRerunContext },
      approved,
      compiled,
      tx,
    )
  }
}

function matchesFrozenCapsule(row: Materialization, frozen: readonly Frozen[] | undefined) {
  if (!frozen) return true
  const capsule = row.preparedCapsule!
  const bound = frozen.find(item => item.preparedCapsuleId === capsule.id)
  return (
    bound?.capsuleHash === capsule.capsuleHash &&
    bound.manifestHash === capsule.manifestHash &&
    (bound.manifestJson === undefined || bound.manifestJson === capsule.manifestJson)
  )
}
