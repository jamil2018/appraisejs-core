import { currentReviewedGroup } from './journey-suite-custody'
import { portableCatalog } from '@/lib/runtime-capsule/portable-operation'
import { preparedManifest } from '@/lib/runtime-capsule/journey-native-plan'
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
import { assessJourneyExport, exportReviewedJourney } from '@/lib/runtime-capsule/journey-export-plan'
import {
  reviewedJourneySelection,
  reviewedResourceHashes,
  reviewedSupplementalLocators,
  verifyJourneyResourceBytes,
} from '@/lib/runtime-capsule/journey-source'
import { resolveAuthoredDefinitions } from '@/lib/runtime-capsule/step-definition-closure'
import { designProof } from './journey-design-gates'
import { readApprovedScenario } from './prepared-scenario-approval'
import { ServiceError } from '@/services/shared/errors'
import { targetHashes } from '@/lib/quality-journey/automation-contracts'

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/)
export const preparedSourceRequest = z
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
type Env = { id: string; targetProjectId: string; name: string; baseUrl: string; scopeVersion: number }
export function environmentChoice(row: Env) {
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
/** The generated code runs outside AppraiseJS, so any site address without credentials, a query or a fragment works. */
function eligibleEnvironment(value: string) {
  const url = URL.parse(value)
  return (
    !!url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  )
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
const exportStages = { ACTIVE: ['AUTOMATION', 'TRIAGE', 'REPORT_REVIEW'], CLOSED: ['CLOSED'] } as const
export const preparedExportJourneyStates = [
  { status: 'ACTIVE', stage: { in: [...exportStages.ACTIVE] } },
  { status: 'CLOSED', stage: { in: [...exportStages.CLOSED] } },
] satisfies Prisma.QualityJourneyWhereInput[]
export const allowsPreparedExport = ({ status, stage }: { status: string; stage: string }) =>
  (status === 'ACTIVE' || status === 'CLOSED') && exportStages[status].some(value => value === stage)

/** A rerun opens a new cycle but runs tests that an earlier cycle prepared. Returns the cycle that prepared them. */
export async function preparationCycleId(
  tx: Pick<Prisma.TransactionClient, 'qualityJourneyCycle'>,
  journeyId: string,
  activeCycleId: string,
) {
  let cycleId = activeCycleId
  for (;;) {
    const cycle = await tx.qualityJourneyCycle.findFirst({
      where: { id: cycleId, journeyId },
      select: { predecessorCycleId: true, scopeJson: true },
    })
    if (!cycle?.predecessorCycleId || !JSON.parse(cycle.scopeJson).rerunProposalId) return cycleId
    cycleId = cycle.predecessorCycleId
  }
}

export async function readApprovedPreparedNativeSource(
  tx: Prisma.TransactionClient,
  input: Pick<z.infer<typeof preparedSourceRequest>, 'targetProjectId' | 'journeyId' | 'capsuleId' | 'capsuleHash'>,
  options: { requireLegacyCompatibility?: boolean; portable?: boolean } = {},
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
      cycleId: await preparationCycleId(tx, input.journeyId, journey.activeCycleId),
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
  if (options.requireLegacyCompatibility !== false) {
    const compatibility = assessJourneyExport(row.manifestJson, options.portable)
    if (!compatibility.eligible) throw conflict(compatibility.reason)
  }
  const manifest = JSON.parse(row.manifestJson)
  if (hashCanonical(manifest) !== row.manifestHash) throw conflict('The prepared manifest has changed.')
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
  if (binding.suite.membership && !(await currentReviewedGroup(tx, binding)))
    throw conflict('The reviewed module, suite or saved steps changed. Review the affected group again.')
  const selection = reviewedJourneySelection(binding)
  const resolved = await resolveAuthoredDefinitions({
    invocations: selection[0].testCase.steps.map(step => step.invocation),
    prisma: tx,
  }).catch(() => {
    throw conflict('The exact published actions or their inputs could not be verified.')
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
    const operations = options.portable
      ? portableCatalog(preparedManifest.parse(manifest).steps, resourceHashes)
      : undefined
    verifyJourneyResourceBytes({ resourceHashes }, resolved.sealedDefinitions, locators, operations)
  } catch {
    throw conflict('A frozen operation, action or locator has changed since preparation.')
  }
  const verificationId = designProof(approval.exact)?.verificationId
  const verified =
    verificationId &&
    (await tx.journeyVerification.findFirst({
      where: { id: verificationId, targetProjectId: row.targetProjectId },
      select: { resultJson: true },
    }))
  if (verificationId && !verified) throw conflict('The verified design behind this check is unavailable.')
  return {
    /** This check asks for permission during a Journey run, because its action changes data. */
    changesData: !!verified && JSON.parse(verified.resultJson).bindings?.permission === 'ask',
    approval: {
      decisionId: approval.decision.id,
      decisionHash: m.decisionHash,
      portfolioRevisionId: m.portfolioRevisionId,
      revision: approval.portfolio.revision,
      cycleId: row.cycleId,
      scenarioRevisionId: m.scenarioRevisionId,
      scenarioHash: m.scenarioContentHash,
    },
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

export async function readPreparedNativeEnvironment(
  tx: Prisma.TransactionClient,
  input: z.infer<typeof preparedSourceRequest>,
) {
  const env = await tx.environment.findFirst({
    where: { ...activeEnvironment(input.targetProjectId), id: input.environmentId },
    select: envSelect,
  })
  if (!env || !eligibleEnvironment(env.baseUrl) || environmentChoice(env).hash !== input.environmentHash)
    throw conflict('The selected native environment has changed or is unavailable.')
  return env
}

export async function exportPreparedNativeSource(value: unknown, client: PrismaClient = prisma) {
  const parsed = preparedSourceRequest.safeParse(value)
  if (!parsed.success)
    throw new ServiceError('Choose one reviewed check, environment and framework.', 'VALIDATION', 400)
  const input = parsed.data
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
    throw conflict('Prepare and download the retained selected-engine source instead of compiling an export.')
  return client.$transaction(async tx => (await compilePreparedExport(tx, input)).compiled)
}

export async function compilePreparedExport(
  tx: Prisma.TransactionClient,
  input: z.infer<typeof preparedSourceRequest>,
) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
    throw conflict('The native review mode exports retained source only.')
  const env = await tx.environment.findFirst({
    where: { ...activeEnvironment(input.targetProjectId), id: input.environmentId },
    select: envSelect,
  })
  if (!env || !eligibleEnvironment(env.baseUrl) || environmentChoice(env).hash !== input.environmentHash)
    throw conflict(
      'The selected export environment has changed or is unavailable. Choose a current environment without credentials.',
    )
  const source = await readApprovedPreparedNativeSource(tx, input)
  return {
    approval: source.approval,
    compiled: exportReviewedJourney({ ...source, baseUrl: env.baseUrl, target: input.target }),
  }
}
