import { missingDesignCoverage } from '@/lib/quality-journey/requirement-coverage'
import type { Prisma, QualityJourneyScenarioRevision } from '@prisma/client'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { targetObservationBundleSchema } from '@/lib/quality-journey/discovery-contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { type ScenarioPortfolio, scenarioPortfolioSchema } from '@/lib/quality-journey/scenario-contracts'
import {
  builtInStepDefinitions,
  computeStepDefinitionHashes,
  stepDefinitionContentHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { exactReviewedScenarioRevision } from './prepared-scenario-approval'
import { readVerifiedDesign } from './journey-design-knowledge'
import {
  assertDesignIntent,
  designMapping,
  designPin,
  designPlan,
  designProof,
  DesignFieldError,
  requireConcrete,
  type DesignPlan,
} from './journey-design-gates'

type Scope = { journeyId: string; targetProjectId: string; discoveryRevisionId: string }
type Db = Prisma.TransactionClient
type Scenario = ScenarioPortfolio['scenarios'][number]
type Mapping = ReturnType<typeof designMapping>

export async function currentDesignPlans(scope: Scope, tx: Db) {
  const design = await readVerifiedDesign(scope, tx)
  if (!design) return null
  if (!design.checks.length || new Set(design.checks.map(check => check.probe.id)).size !== design.checks.length)
    throw new DesignFieldError('probes', 'Resolve missing or ambiguous examples.')
  const revision = await tx.qualityJourneyDiscoveryRevision.findFirstOrThrow({
    where: {
      id: scope.discoveryRevisionId,
      targetProjectId: scope.targetProjectId,
      journeyId: scope.journeyId,
      status: 'COMPLETED',
    },
    select: {
      analysisRevision: { select: { artifact: { select: { artifactJson: true } } } },
      resourceScopeJson: true,
      resourceResolutionJson: true,
      resourceResolutionHash: true,
      targetObservationJson: true,
      targetObservationHash: true,
    },
  })
  if (
    missingDesignCoverage(
      JSON.parse(revision.analysisRevision.artifact.artifactJson),
      design.checks.map(c => c.probe),
    )
  )
    throw new DesignFieldError(
      'probes',
      'The saved checks do not exercise the approved requirements. Design the missing checks before preparing tests.',
    )
  const bundle = targetObservationBundleSchema.parse(JSON.parse(revision.targetObservationJson!))
  const { snapshotId } = design
  if (
    hash(bundle) !== revision.targetObservationHash ||
    bundle.journeyId !== scope.journeyId ||
    bundle.targetProjectId !== scope.targetProjectId ||
    bundle.observations.length !== design.checks.length ||
    bundle.targetSnapshot.snapshotId !== snapshotId
  )
    throw new DesignFieldError('observations', 'The discovery bundle no longer matches the verified states.')
  const plans = design.checks.map((check, index) => {
    const observed = bundle.observations[index]
    if (
      observed.confidence !== 'HIGH' ||
      observed.routeId !== check.probe.route ||
      observed.environmentId !== design.environmentId ||
      observed.fact !== [check.subject, check.signal].join(' · ')
    )
      throw new DesignFieldError(`observations[${index}]`, 'Confirm this transition in the approved environment.')
    return { ...designPlan(design.origin, check), discoveryObservationId: observed.observationId }
  })
  const { resources } = JSON.parse(revision.resourceScopeJson) as {
    resources: Array<{ id: string; contentHash: string }>
  }
  const resolution = JSON.parse(revision.resourceResolutionJson!) as { reusable: Array<{ resourceId: string }> }
  if (hash(resolution) !== revision.resourceResolutionHash)
    throw new DesignFieldError('resources', 'The accepted resource selection changed.')
  const frozen = new Map(resources.map(row => [row.id, row.contentHash]))
  const compatible = new Set(resolution.reusable.map(row => row.resourceId))
  const ids = [...new Set(plans.flatMap(plan => plan.operations.flat()))]
  const current = await tx.stepDefinition.findMany({
    where: { id: { in: ids }, version: '1', status: 'ready' },
    select: {
      id: true,
      definitionHash: true,
      definitionJson: true,
      executionBinding: { select: { bindingHash: true, bindingJson: true } },
    },
  })
  for (const id of ids) {
    const def = builtInStepDefinitions.find(row => row.identity.id === id && row.identity.version === '1')
    const op = defaultOperationDefinitions.find(row => row.id === id && row.version === '1')
    const row = current.find(row => row.id === id)
    const hashes = def && computeStepDefinitionHashes(def)
    if (!op || !compatible.has(`operation:${id}:1`) || frozen.get(`operation:${id}:1`) !== hash(op))
      throw new DesignFieldError(`operation:${id}:1`, 'Select the exact frozen operation before review.')
    if (
      !def ||
      !hashes ||
      !row ||
      !compatible.has(`step:${id}:1`) ||
      frozen.get(`step:${id}:1`) !== hashes.definitionHash ||
      row.definitionHash !== hashes.definitionHash ||
      json(JSON.parse(row.definitionJson)) !== json(def) ||
      !row.executionBinding ||
      row.executionBinding.bindingHash !== hashes.executionHash ||
      stepDefinitionContentHash(JSON.parse(row.executionBinding.bindingJson)) !== hashes.executionHash
    )
      throw new DesignFieldError(`step:${id}:1`, 'Restore the selected ready step and execution binding before review.')
  }
  return plans
}

export function pinnedPlan(scenario: Scenario, plans: DesignPlan[], index: number) {
  const proof = designProof(scenario)
  const plan = plans.find(item => item.check.id === proof?.verificationId)
  if (!plan) throw new DesignFieldError(`scenarios[${index}].enrichment`, 'The verification is no longer current.')
  assertDesignIntent(plan, scenario.behavioralIntent, index)
  if (
    json(scenario.enrichment.observationIds) !== json([plan.discoveryObservationId]) ||
    json(scenario.enrichment.feasibilityNotes) !== json([designPin(plan, scenario)]) ||
    json(scenario.enrichment.resourceAssumptionIds) !== json(plan.resources)
  )
    throw new DesignFieldError(`scenarios[${index}].enrichment`, 'Verify the affected evidence and binding again.')
  return plan
}

/** The assignment projection is not authority. Rebuild the proof from current server records on every write. */
export async function assertDesignPortfolio(portfolio: ScenarioPortfolio, requirements: Set<string>, tx: Db) {
  const plans = await currentDesignPlans(portfolio, tx)
  if (!plans) {
    if (portfolio.scenarios.some(designProof))
      throw new DesignFieldError('enrichment', 'No design evidence was issued for this Journey.')
    return
  }
  requireConcrete(portfolio.coverageRationale, 'coverageRationale')
  const covered = new Set<string>()
  const used = new Set<string>()
  for (const [index, scenario] of portfolio.scenarios.entries()) {
    const plan = pinnedPlan(scenario, plans, index)
    used.add(plan.check.id)
    for (const id of plan.intent.requirementIds) covered.add(id)
  }
  if (
    used.size !== plans.length ||
    used.size !== portfolio.scenarios.length ||
    covered.size !== requirements.size ||
    [...requirements].some(id => !covered.has(id))
  )
    throw new DesignFieldError(
      'coverage',
      'Provide one verified scenario for each approved example and cover every requirement.',
    )
}

export async function assertStoredDesignPortfolio(
  portfolio: Scope & {
    artifactRecordId: string
    contentHash: string
    scenarios: QualityJourneyScenarioRevision[]
  },
  requirements: () => Promise<Set<string>>,
  tx: Db,
) {
  const design = await tx.journeyDesign.findUnique({
    where: { journeyId: portfolio.journeyId },
    select: { journeyId: true },
  })
  if (!design) return
  const artifact = await tx.qualityJourneyArtifact.findFirstOrThrow({
    where: {
      id: portfolio.artifactRecordId,
      journeyId: portfolio.journeyId,
      targetProjectId: portfolio.targetProjectId,
      contentHash: portfolio.contentHash,
    },
  })
  const content = scenarioPortfolioSchema.parse(JSON.parse(artifact.artifactJson))
  if (
    hash(content) !== portfolio.contentHash ||
    content.journeyId !== portfolio.journeyId ||
    content.targetProjectId !== portfolio.targetProjectId ||
    content.discoveryRevisionId !== portfolio.discoveryRevisionId ||
    portfolio.scenarios.some(row => !exactReviewedScenarioRevision(row)) ||
    content.scenarios.length !== portfolio.scenarios.length ||
    content.scenarios.some(
      row =>
        portfolio.scenarios.find(other => other.scenarioRevisionId === row.scenarioRevisionId)?.contentHash !==
        hash(row),
    )
  )
    throw new DesignFieldError('portfolio', 'The review no longer matches its original artifact.')
  await assertDesignPortfolio(content, await requirements(), tx)
}

export async function assertDesignMappings(scope: Scope, scenarios: Scenario[], supplied: Mapping[], tx: Db) {
  const plans = await currentDesignPlans(scope, tx)
  if (!plans) {
    if (scenarios.some(designProof))
      throw new DesignFieldError('enrichment', 'This review requires evidence from its original Journey.')
    return false
  }
  for (const [index, scenario] of scenarios.entries()) {
    const plan = pinnedPlan(scenario, plans, index)
    const mapped = supplied.find(row => row.scenarioRevisionId === scenario.scenarioRevisionId)
    if (!mapped || json(mapped) !== json(designMapping(plan, scenario)))
      throw new DesignFieldError(`scenarios[${index}].steps`, 'The operation, data or locator changed after review.')
  }
  return true
}
