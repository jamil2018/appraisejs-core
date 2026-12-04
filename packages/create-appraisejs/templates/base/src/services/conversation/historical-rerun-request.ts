import { Prisma, type PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { readHistoricalRerun } from '@/services/test-run/historical-rerun-service'

type Context = { kind: string; id: string }
type Answer = { content: string; records: ConversationRecord[] }
type Candidate = { id: string; runId: string; title: string | null }

function attachedRun(context?: Context | null) {
  if (!context) return Prisma.empty
  switch (context.kind) {
    case 'TEST_RUN':
      return Prisma.sql`AND r.id = ${context.id}`
    case 'REPORT':
      return Prisma.sql`AND EXISTS (
        SELECT 1 FROM Report p WHERE p.id = ${context.id} AND p.testRunId = r.id AND p.targetProjectId = r.targetProjectId)`
    case 'TEST_CASE':
      return Prisma.sql`AND EXISTS (
        SELECT 1 FROM TestRunTestCase t JOIN TestCase c ON c.id = t.testCaseId
        WHERE c.id = ${context.id} AND t.testRunId = r.id AND c.targetProjectId = r.targetProjectId)`
    case 'QUALITY_JOURNEY':
      return Prisma.sql`AND cycle.journeyId = ${context.id}`
    default:
      return Prisma.sql`AND 0`
  }
}

function runLink(id: string, title: string): ConversationRecord {
  return { kind: 'TEST_RUN', id, title: title.slice(0, 512) }
}

/** Locate a retained run. The run page owns scope review, permission and execution. */
export async function answerHistoricalRerun(
  targetProjectId: string,
  query: string,
  context?: Context | null,
  client: PrismaClient = prisma,
): Promise<Answer> {
  const name = query.trim()
  if (!name && !context)
    return { content: 'Which approved check should I look up? Give its saved name or run ID.', records: [] }

  // Scenario titles live inside the immutable revision, while a TestRun's name is generated.
  // Search that revision via its execution binding so a later scenario edit cannot retarget the request.
  const matches = await client.$queryRaw<Candidate[]>`
    WITH sources AS (
      SELECT r.id, r.runId, r.name,
        CASE WHEN json_valid(rev.behavioralIntentJson) THEN json_extract(rev.behavioralIntentJson, '$.title') END AS title
      FROM TestRun r
      JOIN QualityJourneyExecutionTestRun binding ON binding.testRunId = r.id AND binding.runId = r.runId
      JOIN QualityJourneyExecutionCycle cycle ON cycle.id = binding.executionCycleId AND cycle.targetProjectId = r.targetProjectId
      JOIN QualityJourneyPreparedRuntimeCapsule capsule ON capsule.id = binding.preparedCapsuleId
        AND capsule.targetProjectId = r.targetProjectId AND capsule.journeyId = cycle.journeyId
      JOIN QualityJourneyAutomationMaterialization materialization ON materialization.id = capsule.materializationId
        AND materialization.targetProjectId = r.targetProjectId AND materialization.journeyId = cycle.journeyId
      JOIN QualityJourneyScenarioRevision rev ON rev.scenarioRevisionId = materialization.scenarioRevisionId
      JOIN QualityJourneyScenarioPortfolioRevision portfolio ON portfolio.id = rev.portfolioRevisionId
        AND portfolio.artifactRevisionId = materialization.portfolioRevisionId
        AND portfolio.targetProjectId = r.targetProjectId AND portfolio.journeyId = cycle.journeyId
      WHERE r.targetProjectId = ${targetProjectId} AND r.intent = 'QUALITY_JOURNEY' AND r.status = 'COMPLETED'
        ${attachedRun(context)}
    )
    SELECT id, runId, title FROM sources
    ${name ? Prisma.sql`WHERE id = ${name} OR runId = ${name} OR name = ${name} COLLATE NOCASE OR title = ${name} COLLATE NOCASE` : Prisma.empty}
    ORDER BY id LIMIT 9`

  if (!matches.length)
    return {
      content:
        'I couldn’t find a matching completed Journey run in this project and context. Check the saved name or run ID.',
      records: [],
    }
  if (matches.length > 1)
    return {
      content:
        'Several historical runs match. Open the run you want to review, or send “Rerun approved check named” followed by its run ID.',
      records: matches.slice(0, 8).map(run => runLink(run.id, `${run.runId} · ${run.title ?? 'Historical check'}`)),
    }

  const run = matches[0]!
  const review = await readHistoricalRerun({ testRunId: run.id, targetProjectId }, client)
  if (!review)
    return {
      content: 'This run’s saved approval or target is unavailable for rerun. Open the run to inspect its evidence.',
      records: [runLink(run.id, 'Open historical run')],
    }
  if (review.status === 'started')
    return {
      content: 'This historical check already has a rerun. Open the source run to see its saved rerun activity.',
      records: [runLink(run.id, 'Open historical run')],
    }
  return {
    content: `Open the run and choose “Rerun this approved check” to review portfolio revision ${review.portfolioRevision} from attempt ${review.attemptId}. Execution requires fresh permission.`,
    records: [
      {
        ...runLink(run.id, `Review approved check · ${review.scenarioTitle}`),
        historicalRerun: { reviewHash: review.reviewHash },
      },
    ],
  }
}
