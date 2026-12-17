import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { appendConversationTurn } from '../../src/services/conversation/conversation-service'
import { hashQualityJourneyExecutionValue, qualityJourneyContractVersion } from '../../src/lib/quality-journey'
import { scenarioBehavioralIntentHash } from '../../src/lib/quality-journey/scenario-contracts'
import { pauseQualityJourneyOperational } from '../../src/services/coordinator/quality-journey-recovery-service'
import { TestRunArtifactAccessService } from '../../src/services/test-run/test-run-artifact-access-service'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '../../src/test/prepared-journey-execution-fixture'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl?.startsWith('file:') || databaseUrl.includes('project.db')) {
  throw new Error('The checkout fixture requires a disposable SQLite database.')
}

const client = new PrismaClient({ datasources: { db: { url: `${databaseUrl}?connection_limit=1` } } })
async function fixture(workspace: string, baseUrl: string, variant: 'failed' | 'passed' = 'failed') {
  const title = 'Guest checkout'
  const prepared = await seedPreparedJourneyExecution(client, workspace, {
    actualOperationId: 'browser.navigation.navigate.to.environment.base.url',
    realRuntime: true,
    baseUrl,
    label: title,
    managed: true,
    consentFixture: true,
    sealSavedLocators: variant === 'failed',
    checkoutFailure: variant === 'failed',
    fixtureSuffix: variant === 'passed' ? 'passed' : '',
  })
  // The cross-project evidence check also runs alone on a freshly migrated database.
  if (variant === 'failed') {
    const id = randomUUID()
    await createTargetProjectFixture(client, {
      id,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `e2e-foreign-checkout:${id}`,
      canonicalPath: `${workspace}/foreign-checkout`,
      displayName: 'Unrelated checkout project',
      fingerprint: hashQualityJourneyExecutionValue(id),
    })
  }
  const { targetProjectId } = prepared
  const { conversation } = await appendConversationTurn(
    {
      targetProjectId,
      idempotencyKey: randomUUID(),
      content:
        variant === 'failed'
          ? 'Check that guest checkout succeeds and its confirmation includes an order number.'
          : 'Check that a guest can open checkout.',
      context: { kind: 'QUALITY_JOURNEY', id: prepared.journeyId, title },
    },
    client,
  )
  return { ...prepared, targetProjectId, conversationId: conversation.id }
}

async function pause(journeyId: string, targetProjectId: string) {
  const journey = await client.qualityJourney.findFirstOrThrow({ where: { id: journeyId, targetProjectId } })
  const { operationalStatus } = await pauseQualityJourneyOperational(
    {
      targetProjectId,
      journeyId,
      expectedStateHash: journey.stateHash,
      expectedVersion: journey.version,
      idempotencyKey: 'pause-checkout-browser-fixture',
      reason: 'Reopen the saved chat with the original run after pausing.',
    },
    client,
  )
  return { operationalStatus }
}

// The predecessor discovery/work-item rows are deliberately absent in this
// disposable Phase 7 fixture. Seed only a later reviewed scenario snapshot;
// it has no prepared capsule, consent, execution cycle, or run.
async function revise(
  journeyId: string,
  targetProjectId: string,
  sourceRevision = 'scenario-r1',
  assertionStep = 'checkout-assertion-step',
) {
  const prior = await client.qualityJourneyScenarioPortfolioRevision.findFirstOrThrow({
    where: { journeyId, targetProjectId, revision: 1 },
    include: { scenarios: true },
  })
  const original = prior.scenarios.find(scenario => scenario.scenarioRevisionId === sourceRevision)
  if (!original) throw new Error('The failed checkout R1 scenario is missing.')
  const behavioralIntent = JSON.parse(original.behavioralIntentJson) as {
    title: string
    narrative: string
    exploratoryRationale: string
    expectedSignals: string[]
    steps: Array<{ stepId: string; action: string; expected: string }>
  }
  const revisedAssertion = 'The confirmation element should contain the text "Receipt reference:".'
  const revisedIntent = {
    ...behavioralIntent,
    expectedSignals: ['The confirmation includes Receipt reference:.'],
    steps: behavioralIntent.steps.map(step =>
      step.stepId === assertionStep ? { ...step, expected: revisedAssertion } : step,
    ),
  }
  const scenarioRevisionId = 'scenario-r2'
  const scenario = {
    stableScenarioId: original.stableScenarioId,
    scenarioRevisionId,
    behavioralIntent: revisedIntent,
    enrichment: JSON.parse(original.enrichmentJson) as object,
    layout: JSON.parse(original.layoutJson) as object,
  }
  const decisionId = 'decision-execution-r2'
  const decisionHash = hashQualityJourneyExecutionValue({ scenarioRevisionId, decision: 'APPROVED', feedback: null })
  const portfolioId = 'portfolio-execution-r2'
  const portfolio = {
    schemaVersion: qualityJourneyContractVersion,
    journeyId,
    targetProjectId,
    cycleId: prior.cycleId,
    discoveryRevisionId: prior.discoveryRevisionId,
    discoveryCompletionHash: prior.discoveryCompletionHash,
    portfolioId: prior.artifactId,
    portfolioRevisionId: 'portfolio-r2',
    predecessorPortfolioRevisionId: prior.artifactRevisionId,
    coverageRationale: prior.coverageRationale,
    graph: JSON.parse(prior.graphJson) as object,
    scenarios: [scenario],
  }
  // The older Phase 7 fixture omits its predecessor Discovery row. The complete checkout pilot retains it.
  const legacy = !(await client.qualityJourneyDiscoveryRevision.count({ where: { id: prior.discoveryRevisionId } }))
  if (legacy) await client.$executeRawUnsafe('PRAGMA foreign_keys=OFF')
  try {
    await client.$transaction(async tx => {
      const artifact = await tx.qualityJourneyArtifact.create({
        data: {
          id: 'artifact-portfolio-r2',
          identityKey: `SCENARIO_PORTFOLIO_REVISION:${prior.artifactId}:portfolio-r2`,
          journeyId,
          targetProjectId,
          cycleId: prior.cycleId,
          kind: 'SCENARIO_PORTFOLIO_REVISION',
          artifactId: prior.artifactId,
          revisionId: 'portfolio-r2',
          contentHash: hashQualityJourneyExecutionValue(portfolio),
          artifactJson: JSON.stringify(portfolio),
        },
      })
      await tx.qualityJourneyScenarioPortfolioRevision.create({
        data: {
          id: portfolioId,
          journeyId,
          targetProjectId,
          cycleId: prior.cycleId,
          discoveryRevisionId: prior.discoveryRevisionId,
          discoveryCompletionHash: prior.discoveryCompletionHash,
          predecessorPortfolioRevisionId: prior.id,
          artifactRecordId: artifact.id,
          artifactId: prior.artifactId,
          artifactRevisionId: 'portfolio-r2',
          revision: 2,
          contentHash: hashQualityJourneyExecutionValue(portfolio),
          behavioralIntentHash: scenarioBehavioralIntentHash(revisedIntent),
          enrichmentHash: original.enrichmentHash,
          layoutHash: original.layoutHash,
          coverageRationale: prior.coverageRationale,
          graphJson: prior.graphJson,
          submissionIdempotencyKey: 'portfolio-submit-r2',
          submissionHash: hashQualityJourneyExecutionValue({ portfolioId, scenarioRevisionId }),
          submittedWorkItemId: prior.submittedWorkItemId,
          submittedAttemptId: prior.submittedAttemptId,
          status: 'APPROVED',
          approvedIntentHash: scenarioBehavioralIntentHash(revisedIntent),
        },
      })
      await tx.qualityJourneyScenarioRevision.create({
        data: {
          id: 'scenario-row-r2',
          portfolioRevisionId: portfolioId,
          stableScenarioId: scenario.stableScenarioId,
          scenarioRevisionId,
          behavioralIntentJson: JSON.stringify(revisedIntent),
          behavioralIntentHash: scenarioBehavioralIntentHash(revisedIntent),
          enrichmentJson: original.enrichmentJson,
          enrichmentHash: original.enrichmentHash,
          layoutJson: original.layoutJson,
          layoutHash: original.layoutHash,
          contentHash: hashQualityJourneyExecutionValue(scenario),
        },
      })
      await tx.qualityJourneyScenarioDecision.create({
        data: {
          id: decisionId,
          portfolioRevisionId: portfolioId,
          scenarioRevisionId,
          decision: 'APPROVED',
          actor: 'USER',
          idempotencyKey: decisionId,
          requestHash: decisionHash,
          contentHash: decisionHash,
        },
      })
      await tx.qualityJourney.update({
        where: { id: journeyId },
        data: { activeScenarioPortfolioRevisionId: portfolioId },
      })
    })
  } finally {
    if (legacy) await client.$executeRawUnsafe('PRAGMA foreign_keys=ON')
  }
  return { scenarioRevisionId, decisionId, revisedAssertion }
}

async function reportPath(testRunId: string, targetProjectId: string) {
  const run = await client.testRun.findFirstOrThrow({ where: { id: testRunId, targetProjectId } })
  const report = await new TestRunArtifactAccessService(client).resolve({
    runId: run.runId,
    kind: 'report',
    storedPath: run.reportPath,
    expectedTargetProjectId: targetProjectId,
  })
  return { absolutePath: report.absolutePath }
}

const [operation, ...args] = process.argv.slice(2)
void (
  operation === 'pause'
    ? pause(args[0]!, args[1]!)
    : operation === 'revise'
      ? revise(args[0]!, args[1]!, args[2], args[3])
      : operation === 'report-path'
        ? reportPath(args[0]!, args[1]!)
        : fixture(args[0]!, args[1]!, args[2] as 'failed' | 'passed')
)
  .then(result => process.stdout.write(`APPRAISE_E2E_FIXTURE=${JSON.stringify(result)}\n`))
  .finally(() => client.$disconnect())
