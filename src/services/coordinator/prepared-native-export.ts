import { verifyCurrentPreparedSavedLocators } from '@/lib/quality-journey/saved-locator-snapshot'
import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { qualityJourneyIdentifierSchema as id } from '@/lib/quality-journey/contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import {
  preservesOrderedScenarioSteps,
  automationTargetBindingSchema,
  preparedRuntimeCapsuleSchema,
} from '@/lib/quality-journey/automation-contracts'
import { reconstructMaterializationSource } from '@/lib/quality-journey/materialization-source-contract'
import {
  assessNativeJourneyCompatibility,
  unqualifiedManagedOperationReason,
  compileReviewedJourney,
  isNativePilotEnvironment,
} from '@/lib/runtime-capsule/journey-native-plan'
import {
  reviewedJourneySelection,
  reviewedResourceHashes,
  reviewedSupplementalLocators,
  verifyJourneyResourceBytes,
} from '@/lib/runtime-capsule/journey-source'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { readApprovedScenario } from './prepared-scenario-approval'
import { ServiceError } from '@/services/shared/errors'
import { targetHashes } from '@/lib/quality-journey/automation-contracts'

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const request = z
  .object({
    targetProjectId: id,
    journeyId: id,
    capsuleId: id,
    capsuleHash: digest,
    environmentId: id,
    environmentHash: digest,
    target: z.enum(['playwright', 'selenium']),
  })
  .strict()
const conflict = (message: string) => new ServiceError(message, 'CONFLICT', 409)
const nativeCompatibilityConflict = (message: string) =>
  new ServiceError(message, 'CONFLICT', 409, {
    protocol: 'PREPARED_NATIVE_COMPATIBILITY_V1',
    reason: 'UNQUALIFIED_OPERATION',
  })
export function checkedPreparedNativeCompatibility(manifestJson: string, manifestHash: string) {
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(manifestJson)
  } catch {
    throw conflict('The prepared manifest is unreadable.')
  }
  if (hashCanonical(manifest) !== manifestHash) throw conflict('The prepared manifest has changed.')
  return {
    manifest,
    requireCompatibility() {
      const compatibility = assessNativeJourneyCompatibility(manifestJson)
      if (!compatibility.eligible)
        throw compatibility.reason === unqualifiedManagedOperationReason
          ? nativeCompatibilityConflict(compatibility.reason)
          : conflict(compatibility.reason)
      return compatibility
    },
  }
}
type Env = { id: string; targetProjectId: string; name: string; baseUrl: string; scopeVersion: number }
function environmentChoice(row: Env) {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.baseUrl,
    hash: hashCanonical({
      project: row.targetProjectId,
      id: row.id,
      name: row.name,
      baseUrl: row.baseUrl,
      version: row.scopeVersion,
    }),
  }
}
const envSelect = { id: true, targetProjectId: true, name: true, baseUrl: true, scopeVersion: true } as const
const activeEnvironment = (targetProjectId: string) => ({
  targetProjectId,
  archivedAt: null,
  username: null,
  passwordEnvironmentVariable: null,
  credentialState: 'NONE' as const,
})
function eligibleEnvironment(url: string) {
  try {
    return isNativePilotEnvironment(url, 'CHROMIUM', false)
  } catch {
    return false
  }
}
export async function preparedExportEnvironments(targetProjectId: string, client: PrismaClient = prisma) {
  const rows = await client.environment.findMany({
    where: activeEnvironment(targetProjectId),
    select: envSelect,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  })
  return rows.filter(row => eligibleEnvironment(row.baseUrl)).map(environmentChoice)
}

// Export reads the current approved package. A completed run does not invalidate its preparation.
export const preparedExportJourneyStates = [
  { status: 'ACTIVE', stage: { in: ['AUTOMATION', 'TRIAGE', 'REPORT_REVIEW'] } },
  { status: 'CLOSED', stage: 'CLOSED' },
] satisfies Prisma.QualityJourneyWhereInput[]

export async function readApprovedPreparedNativeSource(
  tx: Prisma.TransactionClient,
  input: Pick<z.infer<typeof request>, 'targetProjectId' | 'journeyId' | 'capsuleId' | 'capsuleHash'>,
) {
  const journey = await tx.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId, OR: preparedExportJourneyStates },
    select: { activeCycleId: true, activeScenarioPortfolioRevisionId: true },
  })
  if (!journey) throw conflict('Open the Journey’s Test preparation or Results to export its current approved check.')
  const row = await tx.qualityJourneyPreparedRuntimeCapsule.findFirst({
    where: {
      id: input.capsuleId,
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: journey.activeCycleId,
      status: 'PREPARED',
    },
    include: {
      materialization: {
        include: {
          sourceProof: true,
          artifact: true,
          scenarioRevision: true,
          portfolioRevision: true,
          decision: true,
          targetBindingAssociations: { include: { targetBinding: true } },
        },
      },
    },
  })
  if (!row || row.capsuleHash !== input.capsuleHash)
    throw conflict('The prepared capsule changed or is unavailable in this Journey.')
  const m = row.materialization
  const capsule = preparedRuntimeCapsuleSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    capsuleId: row.id,
    journeyId: row.journeyId,
    targetProjectId: row.targetProjectId,
    cycleId: row.cycleId,
    materializationId: row.materializationId,
    inputHash: row.inputHash,
    manifestHash: row.manifestHash,
    status: row.status,
  })
  if (
    hashCanonical(capsule) !== row.capsuleHash ||
    m.targetProjectId !== row.targetProjectId ||
    m.journeyId !== row.journeyId ||
    m.cycleId !== row.cycleId ||
    m.portfolioRecordId !== journey.activeScenarioPortfolioRevisionId
  )
    throw conflict('The prepared identity does not match the active approved portfolio.')
  const { manifest, requireCompatibility } = checkedPreparedNativeCompatibility(row.manifestJson, row.manifestHash)
  const mapped = reconstructMaterializationSource({
    materialization: m,
    proof: m.sourceProof,
    artifact: m.artifact,
    materializationBindings: m.targetBindingAssociations,
    targetBindings: m.targetBindingAssociations.map(link => link.targetBinding),
  })
  const approval = readApprovedScenario(row)
  if (
    !approval ||
    !preservesOrderedScenarioSteps(
      approval.exact.behavioralIntent.steps.map(s => s.stepId),
      mapped.proposal.steps.map(s => s.sourceScenarioStepId),
    )
  )
    throw conflict('A matching direct human approval is required for every prepared step.')
  const originalArtifact = {
    ...manifest,
    decision: { id: m.decisionId, contentHash: m.decisionHash },
    portfolioRevisionId: m.portfolioRevisionId,
    portfolioHash: m.portfolioContentHash,
  }
  if (canonicalContractJson(originalArtifact) !== m.artifactJson)
    throw conflict('The approved materialization and prepared operations differ.')
  const durable = m.targetBindingAssociations[0].targetBinding
  const binding = automationTargetBindingSchema.parse(JSON.parse(durable.bindingJson))
  const hashes = targetHashes(binding)
  if (
    binding.targetProjectId !== row.targetProjectId ||
    binding.suite.id !== durable.suiteId ||
    binding.testCase.id !== durable.testCaseId ||
    hashes.semanticHash !== durable.semanticHash ||
    hashes.suiteHash !== durable.suiteHash ||
    hashes.testCaseHash !== durable.testCaseHash ||
    hashes.stepHash !== durable.stepHash
  )
    throw conflict('The referenced target binding has changed.')
  const compatibility = requireCompatibility()
  const selection = reviewedJourneySelection(binding)
  const resolved = await resolveAuthoredDefinitions({
    invocations: selection[0].testCase.steps.map(step => step.invocation),
    prisma: tx,
  }).catch(() => {
    throw conflict('The exact published step definitions or invocation inputs could not be verified.')
  })
  const supplemental = reviewedSupplementalLocators({
    manifestJson: row.manifestJson,
    scenarioRevisionId: m.scenarioRevisionId,
    preparedCapsuleId: row.id,
    targetProjectId: row.targetProjectId,
  })
  for (const locator of supplemental) resolved.locatorIds.delete(locator.id)
  const resourceHashes = reviewedResourceHashes(durable.resourceHashJson)
  const locatorIds = [
    ...new Set(resourceHashes.filter(item => item.id.startsWith('locator:')).map(item => item.id.slice(8))),
  ]
  if (compatibility.supplementalLocators && locatorIds.length)
    throw conflict('A mixed locator inventory requires the legacy runner.')
  const saved = await verifyCurrentPreparedSavedLocators(tx, row.targetProjectId, row.manifestJson, resourceHashes)
  for (const locator of saved ?? []) resolved.locatorIds.delete(locator.id)
  const locators = saved
    ? saved.map(locator => ({ ...locator, updatedAt: new Date(locator.updatedAt) }))
    : await tx.locator.findMany({
        where: { id: { in: locatorIds }, targetProjectId: row.targetProjectId, archivedAt: null },
        select: { id: true, value: true, updatedAt: true, targetProjectId: true },
      })
  if (locators.length !== locatorIds.length || resolved.locatorIds.size)
    throw conflict('The reviewed locator inventory is unavailable for this native export.')
  try {
    verifyJourneyResourceBytes({ resourceHashes }, resolved.sealedDefinitions, locators)
  } catch {
    throw conflict('A frozen operation, step definition or locator has changed since preparation.')
  }
  return {
    identity: {
      manifestJson: row.manifestJson,
      testCaseId: binding.testCase.id,
      scenarioRevisionId: m.scenarioRevisionId,
      scenarioContentHash: m.scenarioContentHash,
    },
    selection,
    definitions: resolved.sealedDefinitions,
    locators: [...locators, ...supplemental],
  }
}

export async function exportPreparedNativeSource(value: unknown, client: PrismaClient = prisma) {
  const parsed = request.safeParse(value)
  if (!parsed.success)
    throw new ServiceError('Choose one reviewed check, environment and framework.', 'VALIDATION', 400)
  const input = parsed.data
  return client.$transaction(async tx => {
    const env = await tx.environment.findFirst({
      where: { ...activeEnvironment(input.targetProjectId), id: input.environmentId },
      select: envSelect,
    })
    if (!env || !eligibleEnvironment(env.baseUrl) || environmentChoice(env).hash !== input.environmentHash)
      throw conflict(
        'The selected export environment has changed or is unavailable. Choose a current credential-free loopback URL.',
      )
    const source = await readApprovedPreparedNativeSource(tx, input)
    return compileReviewedJourney({ ...source, baseUrl: env.baseUrl, target: input.target })
  })
}
