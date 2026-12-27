import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { journeyCommentaryPrefixes } from '@/services/conversation/journey-conversation-thread-storage'
import { readHistoricalRerunSuccessor } from '@/services/test-run/historical-rerun-service'
import { runTitle, runTitleSelect, stepName } from './run-title'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'
import { buildTestRunsWhereClause } from '@/services/test-run/test-run-helpers'

type Reference = { kind: string; id: string; reportStepId?: string }
type Selection = { reportId: string; reportStepId?: string }
type Resolution =
  | { status: 'resolved'; runId: string; selected?: Selection }
  | { status: 'clarify'; reply: { content: string; records: ConversationRecord[] }; failedRunIds?: string[] }
type Scope = {
  projectId: string
  conversationId?: string
  query: string
  queryKind?: 'TEST_RUN' | 'REPORT' | 'REPORT_STEP'
  context?: Reference | null
  rerunSource?: boolean
}
type Db = Prisma.TransactionClient
const runFields = { id: true, ...runTitleSelect } as const
type Run = Prisma.TestRunGetPayload<{ select: typeof runFields }>
type Match = { run: Run; selected?: Selection; link: ConversationRecord }

function runMatch(run: Run): Match {
  return { run, link: { kind: 'TEST_RUN', id: run.id, title: runTitle(run) } }
}
function ask(content: string, records: ConversationRecord[] = []) {
  return { status: 'clarify' as const, reply: { content, records } }
}

export async function answerRecentFailures(projectId: string, client: PrismaClient = prisma) {
  qualityJourneyIdentifierSchema.parse(projectId)
  // Use the native Runs filter, which counts recorded failures by completion time.
  const rows = await client.testRun.findMany({
    where: {
      targetProjectId: projectId,
      AND: [buildTestRunsWhereClause('recentFailed'), { completedAt: { lte: new Date() } }],
    },
    orderBy: [{ completedAt: 'desc' }, { id: 'asc' }],
    take: 9,
    select: runFields,
  })
  const records = rows.slice(0, 8).map(run => runMatch(run).link)
  const content = records.length
    ? `Here are ${rows.length > records.length ? 'the 8 most recent' : 'the'} failed runs completed in this project in the past ${RECENT_PERIOD_DAYS} days.`
    : `No failed runs were recorded as completed in this project in the past ${RECENT_PERIOD_DAYS} days.`
  return { content, records }
}

function runScope(targetProjectId: string, journeyId?: string): Prisma.TestRunWhereInput {
  return {
    targetProjectId,
    ...(journeyId && { qualityJourneyExecutionBinding: { executionCycle: { journeyId, targetProjectId } } }),
  }
}

async function reportMatch(
  db: Db,
  projectId: string,
  id?: string,
  stepId?: string,
  journeyId?: string,
): Promise<Match | undefined> {
  const scope = { targetProjectId: projectId, testRun: runScope(projectId, journeyId), ...(id && { id }) }
  if (stepId) {
    const step = await db.reportStep.findFirst({
      where: { id: stepId, hidden: false, status: 'FAILED', reportScenario: { reportFeature: { report: scope } } },
      select: {
        id: true,
        name: true,
        reportScenario: {
          select: { reportFeature: { select: { report: { select: { id: true, testRun: { select: runFields } } } } } },
        },
      },
    })
    if (!step) return undefined
    const report = step.reportScenario.reportFeature.report
    return {
      run: report.testRun,
      selected: { reportId: report.id, reportStepId: step.id },
      link: { kind: 'REPORT', id: report.id, reportStepId: step.id, title: stepName(step.name).slice(0, 512) },
    }
  }
  if (!id) return undefined
  const report = await db.report.findFirst({
    where: scope,
    select: { id: true, name: true, testRun: { select: runFields } },
  })
  if (!report) return undefined
  return {
    run: report.testRun,
    selected: { reportId: report.id },
    link: { kind: 'REPORT', id: report.id, title: report.name.slice(0, 512) },
  }
}

type SavedRef = Reference & {
  historicalRerun?: { reviewHash?: string }
  rerunRole?: 'source' | 'successor'
}
const historyFields = { role: true, contextJson: true, recordsJson: true, createdAt: true } as const
type Message = Prisma.ProjectConversationMessageGetPayload<{ select: typeof historyFields }>

function references(message?: Message | null): SavedRef[] {
  if (!message) return []
  try {
    const values: unknown =
      message.role === 'USER' ? [JSON.parse(message.contextJson ?? 'null')] : JSON.parse(message.recordsJson ?? '[]')
    if (!Array.isArray(values) || values.length > 8) return []
    return values.filter(
      value => value && value.destination === undefined && (value.kind === 'TEST_RUN' || value.kind === 'REPORT'),
    )
  } catch {
    return []
  }
}
function isRerunCard(ref: SavedRef) {
  return (
    ref.kind === 'TEST_RUN' &&
    typeof ref.historicalRerun?.reviewHash === 'string' &&
    /^sha256:[a-f0-9]{64}$/.test(ref.historicalRerun.reviewHash)
  )
}

/** Runs of the Journey's newest execution that finished. A rerun still waiting to start doesn't hide the last failure. */
async function newestFinishedRuns(db: Db, projectId: string, journeyId: string) {
  const cycle = await db.qualityJourneyExecutionCycle.findFirst({
    where: { journeyId, targetProjectId: projectId, testRuns: { some: { testRun: { status: 'COMPLETED' } } } },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    select: {
      testRuns: {
        where: { testRun: { targetProjectId: projectId } },
        orderBy: { id: 'asc' },
        select: { testRun: { select: { ...runFields, status: true, result: true } } },
      },
    },
  })
  return cycle?.testRuns.map(({ testRun }) => testRun).filter(run => run.status === 'COMPLETED') ?? []
}

async function newestJourneyFailure(
  db: Db,
  projectId: string,
  journeyId: string,
  runs: Awaited<ReturnType<typeof newestFinishedRuns>>,
): Promise<Resolution> {
  if (runs.length) {
    const failed = runs.filter(run => run.result === 'FAILED')
    if (failed.length > 1)
      return {
        ...ask(
          'Several tests failed in this Journey’s latest run. Choose Attach next to the one you mean, then ask again.',
          failed.slice(0, 8).map(run => runMatch(run).link),
        ),
        failedRunIds: failed.map(run => run.id),
      }
    if (failed.length) return choose(failed.map(runMatch))
    return ask(
      'Nothing failed in this Journey’s latest finished run.',
      runs.slice(0, 8).map(run => runMatch(run).link),
    )
  }
  const pending = await db.testRun.findMany({
    where: runScope(projectId, journeyId),
    select: runFields,
    orderBy: { id: 'asc' },
    take: 9,
  })
  return pending.length ? choose(pending.map(runMatch)) : ask('This Journey has no test runs yet.')
}

async function rerunSourceReference(
  db: Db,
  projectId: string,
  conversationId: string,
  current: SavedRef[],
  journeyId?: string,
) {
  const missing = ask(
    'Open the original run’s saved rerun review, or ask “What happened to the rerun of run <id>?” with its run ID.',
  )
  if (!current.length) return missing
  const matches = await readReferences(db, projectId, current, journeyId)
  if (!matches) return missing
  const cards = current.filter(isRerunCard)
  if (cards.length) return choose(matches)
  let sources = current.filter(ref => ref.kind === 'TEST_RUN' && ref.rerunRole === 'source')
  if (!sources.length) {
    // Older observations can carry only the successor. Recover the source from its
    // saved review only if the execution records still prove that exact relationship.
    const marked = await db.projectConversationMessage.findFirst({
      where: {
        conversationId,
        conversation: { targetProjectId: projectId },
        role: 'APPRAISE',
        recordsJson: { contains: '"historicalRerun":' },
      },
      orderBy: { ordinal: 'desc' },
      select: historyFields,
    })
    sources = references(marked).filter(isRerunCard)
  }
  if (!sources.length) return missing
  const source = await fromReferences(db, projectId, sources, journeyId)
  if (source.status === 'clarify') return source
  const others = matches.filter(match => match.run.id !== source.runId)
  if (!others.length) return choose(matches)
  // Untagged lists are choices. A result containing both runs must label their roles.
  if (matches.length !== others.length && !current.some(ref => ref.rerunRole === 'source')) return choose(matches)
  const successor = await readHistoricalRerunSuccessor({ targetProjectId: projectId, testRunId: source.runId }, db)
  return others.every(match => match.run.id === successor?.successorRunId) ? source : missing
}

function choose(matches: Match[]): Resolution {
  if (!matches.length)
    return ask('Which run do you mean? Attach a run and ask again, or send “Show recent failed runs” to find it.')
  const runs = new Map(matches.map(match => [match.run.id, match.run]))
  if (runs.size > 1)
    return ask(
      'Several runs match. Choose Attach next to the one you mean, then ask again.',
      [...runs.values()].slice(0, 8).map(run => runMatch(run).link),
    )
  const reports = matches.filter(match => match.selected)
  // A status reply can link the run and the same report. A linked step refines that report only.
  const precise = reports.filter(
    match =>
      match.selected?.reportStepId ||
      !reports.some(other => other.selected?.reportId === match.selected?.reportId && other.selected?.reportStepId),
  )
  const unique = new Map(precise.map(match => [JSON.stringify(match.selected), match]))
  if (unique.size > 1)
    return ask(
      'Several failed steps match. Choose Attach next to the one you mean, then ask again.',
      [...unique.values()].slice(0, 8).map(match => match.link),
    )
  const selected = unique.values().next().value?.selected
  return { status: 'resolved', runId: matches[0]!.run.id, ...(selected && { selected }) }
}

async function readReferences(db: Db, projectId: string, refs: Reference[], journeyId?: string) {
  const matches: Match[] = []
  for (const ref of refs) {
    let found: Match | undefined
    if (typeof ref.id === 'string' && ref.id && !('destination' in ref)) {
      if (ref.kind === 'TEST_RUN' && ref.reportStepId === undefined) {
        const run = await db.testRun.findFirst({
          where: { ...runScope(projectId, journeyId), id: ref.id },
          select: runFields,
        })
        if (run) found = runMatch(run)
      } else if (
        ref.kind === 'REPORT' &&
        (ref.reportStepId === undefined || (typeof ref.reportStepId === 'string' && ref.reportStepId))
      ) {
        found = await reportMatch(db, projectId, ref.id, ref.reportStepId, journeyId)
      }
    }
    if (!found) return undefined
    matches.push(found)
  }
  return matches
}

async function fromReferences(db: Db, projectId: string, refs: Reference[], journeyId?: string) {
  const matches = await readReferences(db, projectId, refs, journeyId)
  return matches
    ? choose(matches)
    : ask(
        journeyId
          ? 'The saved reference does not identify a run in the attached Journey. Attach the run you mean and ask again.'
          : 'A referenced run or report is unavailable in this project. Attach a current run and ask again.',
      )
}

export async function resolveFailureReference(input: Scope, client: PrismaClient = prisma): Promise<Resolution> {
  const { projectId, context, conversationId, rerunSource = false } = input
  qualityJourneyIdentifierSchema.parse(projectId)
  const query = input.query.trim()
  return client.$transaction(async db => {
    if (
      conversationId &&
      !(await db.projectConversation.findFirst({
        where: { id: conversationId, targetProjectId: projectId },
        select: { id: true },
      }))
    )
      return ask('The saved chat is unavailable in this project.')
    if (query) {
      const kind = input.queryKind
      const runs =
        !kind || kind === 'TEST_RUN'
          ? await db.testRun.findMany({
              where: { targetProjectId: projectId, OR: [{ id: query }, { runId: query }, { name: query }] },
              orderBy: { id: 'asc' },
              take: 9,
              select: runFields,
            })
          : []
      const matches = runs.map(runMatch)
      const report = !kind || kind === 'REPORT' ? await reportMatch(db, projectId, query) : undefined
      const step = !kind || kind === 'REPORT_STEP' ? await reportMatch(db, projectId, undefined, query) : undefined
      if (report) matches.push(report)
      if (step) matches.push(step)
      return choose(matches)
    }
    const strong = context?.kind === 'TEST_RUN' || context?.kind === 'REPORT'
    if (strong) return fromReferences(db, projectId, [context])
    if (context?.kind === 'TEST_CASE') {
      const runs = await db.testRun.findMany({
        where: {
          targetProjectId: projectId,
          testCases: { some: { testCase: { id: context.id, targetProjectId: projectId } } },
        },
        select: runFields,
        orderBy: { id: 'asc' },
        take: 9,
      })
      return choose(runs.map(runMatch))
    }
    const journeyId = context?.kind === 'QUALITY_JOURNEY' ? context.id : undefined
    const finished = journeyId && !rerunSource ? await newestFinishedRuns(db, projectId, journeyId) : []
    if (conversationId) {
      // A failed lookup or an empty result clears the previous selection. Never skip an
      // APPRAISE reply to find an older, more convenient run. Journey commentary answers nothing, so it clears nothing.
      const latest = await db.projectConversationMessage.findFirst({
        where: {
          conversationId,
          OR: [{ role: 'APPRAISE' }, { role: 'USER', contextJson: { not: null } }],
          NOT: { OR: journeyCommentaryPrefixes.map(prefix => ({ id: { startsWith: prefix } })) },
        },
        orderBy: { ordinal: 'desc' },
        select: historyFields,
      })
      if (latest) {
        const refs = references(latest)
        if (rerunSource) return rerunSourceReference(db, projectId, conversationId, refs, journeyId)
        // In a Journey, “it” is the run that finished after the last answer, or the one that answer was about.
        const outdated = finished.some(run => run.completedAt && run.completedAt > latest.createdAt)
        if (journeyId ? refs.length && !outdated : latest.role === 'APPRAISE' || refs.length)
          return fromReferences(db, projectId, refs, journeyId)
      }
    }
    if (rerunSource)
      return ask(
        'This chat has no saved historical rerun review. Ask “What happened to the rerun of run <id>?” with the original run ID.',
      )
    return journeyId ? newestJourneyFailure(db, projectId, journeyId, finished) : choose([])
  })
}
