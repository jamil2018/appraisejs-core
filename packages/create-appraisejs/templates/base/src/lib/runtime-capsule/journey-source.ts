import type { VerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'
import { hasVerifiedPreparedIntent, preparedIntentRelations } from '@/services/coordinator/prepared-approved-intent'
import { exactReviewedScenarioRevision } from '@/services/coordinator/prepared-scenario-approval'
import { designPlan, designPin, designProof } from '@/services/coordinator/journey-design-gates'
import { readVerifiedDesign } from '@/services/coordinator/journey-design-knowledge'
import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import { readPreparedSavedLocators } from '@/lib/quality-journey/saved-locator-snapshot'
import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { validateRetainedExecutionUseForTestRunInTransaction } from '@/services/coordinator/quality-journey-shared-resource-use-service'
import {
  automationTargetBindingSchema,
  preparedRuntimeCapsuleSchema,
  automationScenarioMaterializationSchema,
  operatorLocatorRequirementId,
} from '@/lib/quality-journey/automation-contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { qualityJourneyExecutionConsentScopeSchema } from '@/lib/quality-journey/execution-contracts'
import { canonicalRuntimeCapsuleJson, hashRuntimeCapsuleValue } from './contracts'
import type { SealedRuntimeStepDefinition } from './step-definition-closure'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

const resourceHash = z.object({ id: z.string(), contentHash: z.string() }).strict()
const legacyResourceHash = resourceHash.extend({
  kind: z.enum(['OPERATION', 'STEP_DEFINITION', 'LOCATOR', 'MODULE']),
  sourceTargetProjectId: z.string().nullable(),
})
const resourceHashes = z.array(z.union([resourceHash, legacyResourceHash]))
const runtimeResourceHashes = (entries: z.infer<typeof resourceHashes>) =>
  entries.map(({ id, contentHash }) => ({ id, contentHash }))
function executableJourneyStep(text: string, keyword: 'Given' | 'When' | 'Then' | 'And' | undefined) {
  if (!text || text !== text.trim() || /[\r\n\u2028\u2029]/.test(text))
    throw new Error('Journey step text must be a single Gherkin line.')
  if (/^(?:Given|When|Then|And|But) \S/.test(text)) return text
  if (/^(?:Given|When|Then|And|But)(?:\s|$)/.test(text) || !keyword)
    throw new Error('Journey step text needs an executable Gherkin keyword.')
  return `${keyword} ${text}`
}
const sourceSchema = z
  .object({
    nativeTarget: z.enum(['playwright', 'selenium']).optional(),
    nativePreflight: z.literal('typed-v1').optional(),
    preparedCapsuleId: z.string(),
    capsuleHash: z.string(),
    manifestHash: z.string(),
    manifestJson: z.string(),
    materializationId: z.string(),
    scenarioRevisionId: z.string(),
    scenarioContentHash: z.string(),
    targetBindingId: z.string(),
    targetBindingHash: z.string(),
    testCaseId: z.string(),
    suiteId: z.string(),
    resourceHashes,
  })
  .passthrough()

type FrozenSource = z.infer<typeof sourceSchema>
type ExecutionCycle = Prisma.QualityJourneyExecutionCycleGetPayload<Record<string, never>>

async function verifyTypedExecutionConsent(
  client: Prisma.TransactionClient,
  source: FrozenSource,
  cycle: ExecutionCycle,
  sources: FrozenSource[],
) {
  const grants = await client.qualityJourneyExecutionConsent.findMany({ where: { executionCycleId: cycle.id } })
  const grant = grants[0]
  const scope = grant && qualityJourneyExecutionConsentScopeSchema.parse(JSON.parse(grant.scopeJson))
  if (
    grants.length !== 1 ||
    !grant ||
    !scope ||
    grant.journeyId !== cycle.journeyId ||
    grant.targetProjectId !== cycle.targetProjectId ||
    grant.grantSource !== 'UI' ||
    grant.status !== 'CONSUMED' ||
    grant.revokedAt ||
    !grant.usedAt ||
    !grant.grantedAt ||
    !grant.expiresAt ||
    grant.usedAt < grant.grantedAt ||
    grant.usedAt >= grant.expiresAt ||
    hashRuntimeCapsuleValue(scope) !== grant.scopeHash ||
    scope.nativePreflight !== source.nativePreflight ||
    scope.nativeTarget !== source.nativeTarget ||
    !source.nativeTarget ||
    scope.targetProjectId !== cycle.targetProjectId ||
    scope.targetFingerprint !== cycle.targetFingerprint ||
    scope.environmentSnapshotHash !== cycle.environmentSnapshotHash ||
    scope.checkpoint !== `START_EXECUTION:${cycle.environmentId}:${cycle.browserEngine}` ||
    scope.preparedRuntimeCapsuleIds.length !== sources.length ||
    sources.some(
      item =>
        item.nativePreflight !== source.nativePreflight ||
        item.nativeTarget !== source.nativeTarget ||
        !scope.preparedRuntimeCapsuleIds.includes(item.preparedCapsuleId) ||
        scope.resourceHashes[item.preparedCapsuleId] !== hashRuntimeCapsuleValue(item.resourceHashes),
    )
  )
    throw new Error('Typed admission requires the consumed grant for this exact frozen execution scope.')
}

async function verifyPreparedSource(client: Prisma.TransactionClient, source: FrozenSource, cycle: ExecutionCycle) {
  const prepared = await client.qualityJourneyPreparedRuntimeCapsule.findUniqueOrThrow({
    where: { id: source.preparedCapsuleId },
    include: {
      materialization: {
        include: {
          ...preparedIntentRelations,
          journey: { select: { designer: { select: { environmentId: true } } } },
        },
      },
    },
  })
  const capsuleIdentity = preparedRuntimeCapsuleSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    capsuleId: prepared.id,
    journeyId: prepared.journeyId,
    targetProjectId: prepared.targetProjectId,
    cycleId: prepared.cycleId,
    materializationId: prepared.materializationId,
    inputHash: prepared.inputHash,
    manifestHash: prepared.manifestHash,
    status: prepared.status,
  })
  if (
    prepared.journeyId !== cycle.journeyId ||
    prepared.targetProjectId !== cycle.targetProjectId ||
    prepared.manifestJson !== source.manifestJson ||
    prepared.manifestHash !== source.manifestHash ||
    hashRuntimeCapsuleValue(JSON.parse(source.manifestJson)) !== source.manifestHash ||
    hashRuntimeCapsuleValue(capsuleIdentity) !== source.capsuleHash ||
    prepared.capsuleHash !== source.capsuleHash
  )
    throw new Error('Journey prepared capsule content hashes are invalid.')
  const saved = readPreparedSavedLocators(cycle.targetProjectId, source.manifestJson, source.resourceHashes)
  if (
    saved &&
    canonicalRuntimeCapsuleJson(saved) !==
      canonicalRuntimeCapsuleJson(JSON.parse(prepared.materialization.artifactJson).savedLocators)
  )
    throw new Error('The approved materialization and saved locator snapshot differ.')
  verifyMaterializedScenario(prepared, source)
  // The policy comes exclusively from a re-derived proof for this exact immutable approved revision.
  // Changing the project rollout switch cannot opt this run out of its original restrictions.
  const row = prepared.materialization
  const designer = row.journey?.designer
  const scenario = row.scenarioRevision && exactReviewedScenarioRevision(row.scenarioRevision)
  const pin = scenario && designProof(scenario)
  if (!designer && !pin) return
  if (
    !designer ||
    !scenario ||
    !pin ||
    !hasVerifiedPreparedIntent(row) ||
    designer.environmentId !== cycle.environmentId ||
    cycle.browserEngine !== 'CHROMIUM' ||
    source.nativeTarget ||
    row.scenarioRevision.contentHash !== source.scenarioContentHash ||
    row.journeyId !== cycle.journeyId ||
    row.targetProjectId !== cycle.targetProjectId ||
    row.targetBindingAssociations[0]?.targetBinding.testCaseId !== source.testCaseId ||
    hashRuntimeCapsuleValue(JSON.parse(row.targetBindingAssociations[0].targetBinding.bindingJson)) !==
      source.targetBindingHash
  )
    throw new Error('Journey run does not match its verified design.')
  const design = await readVerifiedDesign(
    {
      journeyId: cycle.journeyId,
      targetProjectId: cycle.targetProjectId,
      discoveryRevisionId: row.portfolioRevision.discoveryRevisionId,
    },
    client,
  )
  const check = design?.checks.find(candidate => candidate.id === pin.verificationId)
  if (
    !design ||
    !check ||
    design.environmentId !== cycle.environmentId ||
    designPin(
      { ...designPlan(design.origin, check), discoveryObservationId: scenario.enrichment.observationIds[0] },
      scenario,
    ) !== scenario.enrichment.feasibilityNotes[0]
  )
    throw new Error('The approved design policy changed.')
  const { route, detailRoute, kind, region, expected, query, targetRole, fieldName, pressEnter, retainQuery } =
    check.probe
  return {
    caseId: source.testCaseId,
    origin: design.origin,
    ...(design.loadResources && { loadResources: true }),
    route,
    kind,
    ...(detailRoute ? { detailRoute } : {}),
    ...(region ? { region } : {}),
    ...(fieldName && { fieldName }),
    ...(pressEnter && { pressEnter }),
    ...(retainQuery && { retainQuery }),
    ...(targetRole ? { targetRole } : {}),
    ...(expected ? { expected } : {}),
    ...(query ? { query } : {}),
    bindings: check.bindings,
    operations: pin.operations.flat(),
  } satisfies VerifiedRun
}

function verifyMaterializedScenario(
  prepared: Prisma.QualityJourneyPreparedRuntimeCapsuleGetPayload<{ include: { materialization: true } }>,
  source: FrozenSource,
) {
  if (
    prepared.materializationId !== source.materializationId ||
    prepared.materialization.scenarioRevisionId !== source.scenarioRevisionId ||
    prepared.materialization.scenarioContentHash !== source.scenarioContentHash ||
    prepared.materialization.status !== 'MATERIALIZED'
  )
    throw new Error('Journey prepared capsule lineage or content hashes are invalid.')
}

function verifyRunEnvironmentSnapshot(
  run: {
    environmentSnapshotJson: string | null
    environmentSnapshotHash: string | null
    environmentSnapshotVersion: number | null
  },
  cycle: ExecutionCycle,
) {
  if (
    run.environmentSnapshotJson !== cycle.environmentSnapshotJson ||
    run.environmentSnapshotHash !== cycle.environmentSnapshotHash ||
    run.environmentSnapshotVersion !== cycle.environmentSnapshotVersion
  )
    throw new Error('Journey runtime environment snapshot differs from its immutable execution cycle.')
}

export async function loadJourneyCapsuleSource(client: PrismaClient, testRunId: string) {
  return client.$transaction(tx => loadJourneyCapsuleSourceInTransaction(tx, testRunId))
}

/** Compare the sealed command against the persisted choice even when the command omits a mode. */
export async function readFrozenNativePreflight(client: Prisma.TransactionClient, testRunId: string) {
  const binding = await client.qualityJourneyExecutionTestRun.findUnique({
    where: { testRunId },
    select: {
      preparedCapsuleId: true,
      executionCycle: { select: { preparedCapsulesJson: true, preparedCapsulesHash: true } },
    },
  })
  if (!binding) return
  const raw: unknown = JSON.parse(binding.executionCycle.preparedCapsulesJson)
  const sources = z.array(sourceSchema).parse(raw)
  const selected = sources.filter(source => source.preparedCapsuleId === binding.preparedCapsuleId)
  if (selected.length !== 1 || hashRuntimeCapsuleValue(raw) !== binding.executionCycle.preparedCapsulesHash)
    throw new Error('The frozen execution selection is unavailable.')
  return selected[0]!.nativePreflight
}

/** Internal transaction-local capture; returns inert data, never publication authority. */
export async function loadJourneyCapsuleSourceInTransaction(client: Prisma.TransactionClient, testRunId: string) {
  const checked = await validateRetainedExecutionUseForTestRunInTransaction(client, testRunId)
  const sharedResourceProtection = checked.protection
  const owner = await client.qualityJourneyExecutionTestRun.findUniqueOrThrow({
    where: { testRunId },
    include: {
      executionCycle: true,
      testRun: {
        include: { testCases: { select: { id: true, testCaseId: true, testSuiteId: true }, orderBy: { id: 'asc' } } },
      },
    },
  })
  const { executionCycle: cycle, testRun: run, ...bindingIdentity } = owner
  const capturedRun = {
    id: run.id,
    intent: run.intent,
    runId: run.runId,
    targetProjectId: run.targetProjectId,
    environmentId: run.environmentId,
    browserEngine: run.browserEngine,
    environmentSnapshotJson: run.environmentSnapshotJson,
    environmentSnapshotHash: run.environmentSnapshotHash,
    environmentSnapshotVersion: run.environmentSnapshotVersion,
    testCases: run.testCases,
  }
  if (hashRuntimeCapsuleValue({ run: capturedRun, binding: bindingIdentity, cycle }) !== checked.runSourceHash)
    throw new Error('Journey copied run/cycle rows differ from the validated persisted join.')
  verifyRunEnvironmentSnapshot(owner.testRun, cycle)
  const sources = z.array(sourceSchema).parse(JSON.parse(cycle.preparedCapsulesJson))
  if (hashRuntimeCapsuleValue(JSON.parse(cycle.preparedCapsulesJson)) !== cycle.preparedCapsulesHash)
    throw new Error('Journey execution source snapshot was modified.')
  const source = sources.find(item => item.preparedCapsuleId === owner.preparedCapsuleId)
  if (
    !source ||
    owner.testRun.targetProjectId !== cycle.targetProjectId ||
    owner.testRun.runId !== owner.runId ||
    owner.testRun.environmentId !== cycle.environmentId ||
    owner.testRun.browserEngine !== cycle.browserEngine
  )
    throw new Error('Journey execution run ownership does not match its frozen cycle.')
  const project = await client.targetProject.findUnique({
    where: { id: cycle.targetProjectId },
    select: { automationFramework: true },
  })
  requireCompatibleProjectAutomation(cycle.targetProjectId, project?.automationFramework, source.nativeTarget)
  const verifiedRun = await verifyPreparedSource(client, source, cycle)
  if (source.nativePreflight) await verifyTypedExecutionConsent(client, source, cycle, sources)
  const bindingRow = await client.qualityJourneyAutomationTargetBinding.findUniqueOrThrow({
    where: { id: source.targetBindingId },
  })
  const binding = automationTargetBindingSchema.parse(JSON.parse(bindingRow.bindingJson))
  const bindingResourceHashes = resourceHashes.parse(JSON.parse(bindingRow.resourceHashJson))
  if (
    hashRuntimeCapsuleValue(binding) !== source.targetBindingHash ||
    hashRuntimeCapsuleValue(runtimeResourceHashes(bindingResourceHashes)) !==
      hashRuntimeCapsuleValue(runtimeResourceHashes(source.resourceHashes)) ||
    hashRuntimeCapsuleValue(bindingResourceHashes) !== hashRuntimeCapsuleValue(source.resourceHashes) ||
    binding.targetProjectId !== cycle.targetProjectId ||
    binding.testCase.id !== source.testCaseId ||
    binding.suite.id !== source.suiteId
  )
    throw new Error('Journey prepared source binding is corrupt.')
  const links = owner.testRun.testCases
  if (links.length !== 1 || links[0].testCaseId !== binding.testCase.id || links[0].testSuiteId !== binding.suite.id)
    throw new Error('Journey runtime case selection differs from its immutable source.')
  const recheckedProtection = await validateRetainedExecutionUseForTestRunInTransaction(client, testRunId)
  if (
    recheckedProtection.protection !== sharedResourceProtection ||
    recheckedProtection.runSourceHash !== checked.runSourceHash
  )
    throw new Error('Journey source identity or protection changed during capture.')
  return {
    sharedResourceProtection,
    ...(verifiedRun ? { verifiedRun } : {}),
    supplementalLocators: reviewedSupplementalLocators({
      manifestJson: source.manifestJson,
      scenarioRevisionId: source.scenarioRevisionId,
      preparedCapsuleId: source.preparedCapsuleId,
      targetProjectId: cycle.targetProjectId,
    }),
    identity: {
      targetFingerprint: cycle.targetFingerprint,
      journeyId: cycle.journeyId,
      executionCycleId: cycle.id,
      cycleId: cycle.cycleId,
      ...source,
    },
    resourceHashes: runtimeResourceHashes(source.resourceHashes),
    selection: reviewedJourneySelection(binding),
  }
}

export function reviewedSupplementalLocators(source: {
  manifestJson: string
  scenarioRevisionId: string
  preparedCapsuleId: string
  targetProjectId: string
}) {
  const manifest = JSON.parse(source.manifestJson)
  const requirements = z
    .array(automationScenarioMaterializationSchema.shape.steps.element.shape.locatorRequirements.element)
    .parse(manifest.locatorRequirements)
  const locators = new Map<
    string,
    { id: string; name: string; value: string; locatorGroupId: string; updatedAt: Date; targetProjectId: string }
  >()
  for (const requirement of requirements)
    if (requirement.reviewedSelector) {
      const id = operatorLocatorRequirementId(source.scenarioRevisionId, requirement.reviewedSelector)
      if (requirement.requirementId !== id) throw new Error('Journey supplemental locator identity changed.')
      locators.set(id, {
        id,
        name: requirement.reviewedSelector.reason,
        value: requirement.reviewedSelector.selector,
        locatorGroupId: `prepared:${source.preparedCapsuleId}`,
        updatedAt: new Date(0),
        targetProjectId: source.targetProjectId,
      })
    }
  return [...locators.values()]
}

export function reviewedJourneySelection(binding: z.infer<typeof automationTargetBindingSchema>) {
  return [
    {
      suite: { id: binding.suite.id, name: binding.suite.name },
      testCase: {
        id: binding.testCase.id,
        title: binding.testCase.title,
        description: binding.testCase.description,
        steps: binding.testCase.steps.map((step, index) => {
          const invocation = stepInvocationSchema.parse(JSON.parse(step.invocationJson))
          return {
            id: `qjstep_${index}`,
            order: step.order,
            label: step.label,
            gherkinStep: executableJourneyStep(step.gherkinStep, invocation.presentation?.keyword),
            invocation,
          }
        }),
      },
    },
  ]
}
export function reviewedResourceHashes(raw: string) {
  return runtimeResourceHashes(resourceHashes.parse(JSON.parse(raw)))
}

export type JourneyCapsuleSource = Awaited<ReturnType<typeof loadJourneyCapsuleSource>>

/** Validate the same in-memory resource bytes supplied to the compiler. */
export function verifyJourneyResourceBytes(
  source: Pick<JourneyCapsuleSource, 'resourceHashes'>,
  definitions: SealedRuntimeStepDefinition[],
  locators: Array<{ id: string; value: string; updatedAt: Date; targetProjectId: string }>,
) {
  const frozen = new Map(source.resourceHashes.map(item => [item.id, item.contentHash]))
  for (const definition of definitions) {
    if (frozen.get(`step:${definition.step.id}:${definition.step.version}`) !== definition.hashes.definition)
      throw new Error('Journey Step Definition bytes differ from the approved resource hash.')
    if (definition.definition.execution?.kind !== 'operation')
      throw new Error('Journey execution requires an exact canonical operation binding.')
  }
  for (const locator of locators) {
    const bytes = {
      id: locator.id,
      value: locator.value,
      updatedAt: locator.updatedAt,
      targetProjectId: locator.targetProjectId,
    }
    if (frozen.get(`locator:${locator.id}`) !== hashRuntimeCapsuleValue(bytes))
      throw new Error('Journey locator bytes differ from the approved resource hash.')
  }
  for (const [id, contentHash] of frozen) {
    if (!id.startsWith('operation:')) continue
    const operation = defaultOperationDefinitions.find(item => `operation:${item.id}:${item.version}` === id)
    if (!operation || hashRuntimeCapsuleValue(operation) !== contentHash)
      throw new Error('Journey operation handler differs from its approved resource hash.')
  }
}
