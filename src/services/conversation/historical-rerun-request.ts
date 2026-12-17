import { Prisma, type PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { readHistoricalRerun } from '@/services/test-run/historical-rerun-service'

type Context = { kind: string; id: string }
type Answer = { content: string; records: ConversationRecord[] }
type Candidate = { id: string; runId: string; title: string | null; scenarioRevisionId: string | null }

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
        WHERE c.id = ${context.id} AND t.testRunId = r.id AND c.targetProjectId = r.targetProjectId
          AND (r.id NOT GLOB 'qjgtr_*' OR c.id = json_extract(member.value, '$.testCaseId')))`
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
        CASE WHEN r.id GLOB 'qjgtr_*' THEN rev.scenarioRevisionId END AS scenarioRevisionId,
        json_extract(member.value, '$.testCaseId') AS testCaseId,
        CASE WHEN json_valid(rev.behavioralIntentJson) THEN json_extract(rev.behavioralIntentJson, '$.title') END AS title
      FROM TestRun r
      JOIN QualityJourneyExecutionTestRun binding ON binding.testRunId = r.id AND binding.runId = r.runId
      JOIN QualityJourneyExecutionCycle cycle ON cycle.id = binding.executionCycleId AND cycle.targetProjectId = r.targetProjectId
      JOIN json_each(CASE WHEN json_valid(cycle.preparedCapsulesJson) THEN cycle.preparedCapsulesJson ELSE '[]' END) member
      JOIN QualityJourneyPreparedRuntimeCapsule capsule ON capsule.id = json_extract(member.value,'$.preparedCapsuleId')
        AND capsule.targetProjectId = r.targetProjectId AND capsule.journeyId = cycle.journeyId
      JOIN QualityJourneyAutomationMaterialization materialization ON materialization.id = capsule.materializationId
        AND materialization.targetProjectId = r.targetProjectId AND materialization.journeyId = cycle.journeyId
      JOIN QualityJourneyScenarioRevision rev ON rev.scenarioRevisionId = materialization.scenarioRevisionId
      JOIN QualityJourneyScenarioPortfolioRevision portfolio ON portfolio.id = rev.portfolioRevisionId
        AND portfolio.artifactRevisionId = materialization.portfolioRevisionId
        AND portfolio.targetProjectId = r.targetProjectId AND portfolio.journeyId = cycle.journeyId
      WHERE r.targetProjectId = ${targetProjectId} AND r.intent = 'QUALITY_JOURNEY' AND r.status = 'COMPLETED'
        AND ((r.id NOT GLOB 'qjgtr_*' AND binding.preparedCapsuleId = capsule.id) OR
          (r.id GLOB 'qjgtr_*' AND json_extract(member.value,'$.scenarioRevisionId') = rev.scenarioRevisionId
           AND EXISTS (SELECT 1 FROM TestRunTestCase t WHERE t.testRunId = r.id AND t.testCaseId = json_extract(member.value, '$.testCaseId'))))
        ${attachedRun(context)}
    )
    SELECT id, runId, title, scenarioRevisionId FROM sources
    ${name ? Prisma.sql`WHERE id = ${name} OR runId = ${name} OR testCaseId = ${name} OR scenarioRevisionId = ${name} OR name = ${name} COLLATE NOCASE OR title = ${name} COLLATE NOCASE` : Prisma.empty}
    ORDER BY id, scenarioRevisionId LIMIT 9`

  if (!matches.length)
    return {
      content:
        'I couldn’t find a matching completed Journey run in this project and context. Check the saved name or run ID.',
      records: [],
    }
  if (matches.length > 1) {
    // Reply records are unique by run. Keep the scenario choices visible even
    // when the same run is the source of every matching check.
    const choices = matches.slice(0, 8)
    const grouped = choices.some(run => run.scenarioRevisionId)
    const links = new Map(
      choices.map(run => [
        run.id,
        runLink(run.id, run.scenarioRevisionId ? run.runId : [run.runId, run.title ?? 'Historical check'].join(' · ')),
      ]),
    )
    return {
      content: grouped
        ? [
            'Several historical checks match. Attach the original run and specify the check title or scenario revision ID.',
            ...choices.map(run =>
              [run.runId, run.scenarioRevisionId, run.title?.slice(0, 120)].filter(Boolean).join(' · '),
            ),
          ].join('\n')
        : 'Several historical runs match. Open the run you want to review, or send “Rerun approved check named” followed by its run ID.',
      records: [...links.values()],
    }
  }

  const run = matches[0]!
  const selection = run.scenarioRevisionId ? { scenarioRevisionId: run.scenarioRevisionId } : {}
  const review = await readHistoricalRerun({ testRunId: run.id, targetProjectId, ...selection }, client)
  if (
    !review ||
    (run.scenarioRevisionId && review.status === 'ready' && run.scenarioRevisionId !== review.scenarioRevisionId)
  )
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
        historicalRerun: { reviewHash: review.reviewHash, ...selection },
      },
    ],
  }
}
