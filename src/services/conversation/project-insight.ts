import { TestRunResult, type Prisma, type PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { nameLocatorsInText } from '@/lib/locator-step-text'
import { failureLabels } from '@/lib/test-failure/labels'
import { formatDateTime } from '@/lib/utils'
import { readSortedFailures } from '@/services/report/sorted-failures'
import { ServiceError } from '@/services/shared/errors'
import { readLocatorNames } from '@/services/test-case/locator-names'
import { getTestRunLogsService } from '@/services/test-run/test-run-service'

import { runName, runTitle, runTitleSelect, stepName } from './run-title'

type Insight = { text: string; records: ConversationRecord[]; evidence: unknown }

const maxCases = 100
const maxLinks = 5
const maxError = 1500
const maxLog = 12_000
const dayMs = 86_400_000

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`
const clip = (value: string | null | undefined, limit: number) =>
  value && value.length > limit ? `${value.slice(0, limit)}… [cut]` : (value ?? undefined)

const runFields = {
  id: true,
  runId: true,
  status: true,
  result: true,
  evidenceHealth: true,
  startedAt: true,
  browserEngine: true,
  environment: { select: { name: true, baseUrl: true } },
  runtimeCapsuleExecutionAttempt: { select: { startedAt: true } },
  ...runTitleSelect,
} satisfies Prisma.TestRunSelect
type Run = Prisma.TestRunGetPayload<{ select: typeof runFields }>

const newestFirst = [{ startedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.TestRunOrderByWithRelationInput[]

function describeRun(run: Run) {
  const began = run.runtimeCapsuleExecutionAttempt?.startedAt ?? run.startedAt
  return {
    runId: run.id,
    name: runName(run),
    madeBy: run.intent === 'QUALITY_JOURNEY' ? 'Journey' : 'saved tests',
    environment: run.environment.name,
    status: run.status,
    result: run.result,
    started: formatDateTime(began),
    finished: run.completedAt ? formatDateTime(run.completedAt) : null,
    durationSeconds: run.completedAt ? Math.max(0, Math.round((+run.completedAt - +began) / 100) / 10) : null,
  }
}

async function scenarioCounts(runIds: string[], client: PrismaClient) {
  const rows = await client.testRunTestCase.groupBy({
    by: ['testRunId', 'result'],
    where: { testRunId: { in: runIds } },
    _count: { _all: true },
  })
  const counts = new Map(runIds.map(id => [id, { total: 0, passed: 0, failed: 0, noResult: 0 }]))
  for (const row of rows) {
    const entry = counts.get(row.testRunId)!
    const key = row.result === 'PASSED' ? 'passed' : row.result === 'FAILED' ? 'failed' : 'noResult'
    entry[key] += row._count._all
    entry.total += row._count._all
  }
  return counts
}

function countsText({
  total,
  passed,
  failed,
  noResult,
}: {
  total: number
  passed: number
  failed: number
  noResult: number
}) {
  return `${passed} of ${plural(total, 'scenario')} passed${failed ? `, ${failed} failed` : ''}${noResult ? `, ${noResult} without a result` : ''}.`
}

const link = (run: Run): ConversationRecord => ({ kind: 'TEST_RUN', id: run.id, title: runTitle(run).slice(0, 512) })

export type RunFilter = {
  days: number
  result: 'ANY' | TestRunResult
  environment: string
  test: string
  limit: number
}

export async function listProjectInsightRuns(
  targetProjectId: string,
  { days, result, environment, test, limit }: RunFilter,
  client: PrismaClient = prisma,
): Promise<Insight> {
  const contains = { contains: test }
  const where: Prisma.TestRunWhereInput = {
    targetProjectId,
    ...(days && { startedAt: { gte: new Date(Date.now() - days * dayMs) } }),
    ...(result !== 'ANY' && { result }),
    ...(environment && { environment: { name: { contains: environment } } }),
    ...(test && {
      OR: [
        { name: contains },
        { testCases: { some: { testCase: { title: contains } } } },
        { testCases: { some: { testSuite: { name: contains } } } },
      ],
    }),
  }
  const [groups, scenarios, rows] = await Promise.all([
    client.testRun.groupBy({ by: ['result'], where, _count: { _all: true } }),
    client.testRunTestCase.groupBy({ by: ['result'], where: { testRun: where }, _count: { _all: true } }),
    client.testRun.findMany({ where, orderBy: newestFirst, take: limit, select: runFields }),
  ])
  const counts = await scenarioCounts(
    rows.map(run => run.id),
    client,
  )
  const matching = groups.reduce((sum, group) => sum + group._count._all, 0)
  const byResult = Object.fromEntries(groups.map(group => [group.result, group._count._all]))
  const latest = rows[0]
  return {
    evidence: {
      now: formatDateTime(new Date()),
      matchingRuns: matching,
      runsByResult: byResult,
      scenarioResultsAcrossMatchingRuns: Object.fromEntries(scenarios.map(row => [row.result, row._count._all])),
      runsNewestFirst: rows.map(run => ({ ...describeRun(run), scenarios: counts.get(run.id) })),
    },
    text: latest
      ? `Found ${plural(matching, 'run')}: ${groups.map(group => `${group._count._all} ${group.result.toLowerCase()}`).join(', ')}. The latest is ${runTitle(latest)}. ${countsText(counts.get(latest.id)!)}`
      : 'No runs match in this project.',
    records: rows.slice(0, maxLinks).map(link),
  }
}

/** “latest” is the newest run in the project, or in one Journey. Anything else is a run's ID or exact name. */
async function findRun(targetProjectId: string, run: string, client: PrismaClient, journeyId?: string) {
  const reference = run.trim()
  return client.testRun.findFirst({
    where: {
      targetProjectId,
      ...(journeyId && { qualityJourneyExecutionBinding: { executionCycle: { journeyId, targetProjectId } } }),
      ...(!/^latest$/i.test(reference) && { OR: [{ id: reference }, { runId: reference }, { name: reference }] }),
    },
    orderBy: newestFirst,
    select: runFields,
  })
}

const failedPart = { status: 'FAILED' } as const
const reportedScenario = {
  id: true,
  steps: {
    where: failedPart,
    orderBy: { order: 'asc' },
    take: 3,
    select: { id: true, name: true, errorMessage: true, errorTrace: true },
  },
  hooks: { where: failedPart, take: 2, select: { keyword: true, errorMessage: true } },
} satisfies Prisma.ReportScenarioSelect

export async function readTestRun(
  targetProjectId: string,
  reference: string,
  client: PrismaClient = prisma,
  journeyId?: string,
): Promise<Insight> {
  const run = await findRun(targetProjectId, reference, client, journeyId)
  if (!run) return { text: 'No matching run in this project.', records: [], evidence: { found: false } }
  const report = { targetProjectId, testRunId: run.id }
  const [counts, cases, reports] = await Promise.all([
    scenarioCounts([run.id], client),
    client.testRunTestCase.findMany({
      where: { testRunId: run.id },
      orderBy: [{ result: 'desc' }, { id: 'asc' }],
      take: maxCases,
      select: {
        result: true,
        testCase: { select: { id: true, title: true } },
        testSuite: { select: { name: true } },
        reportTestCases: {
          where: { report },
          take: 1,
          select: { reportScenario: { select: reportedScenario } },
        },
      },
    }),
    client.report.findMany({ where: report, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true } }),
  ])
  const sorted = (
    await Promise.all(reports.map(({ id }) => readSortedFailures({ targetProjectId, reportId: id }, client)))
  ).flat()
  const total = counts.get(run.id)!
  let traces = 0
  const scenarios = cases.map(row => {
    const reported = row.result === 'PASSED' ? undefined : row.reportTestCases[0]?.reportScenario
    const steps = reported?.steps.map(step => {
      const reason = sorted.find(item => item.reportStepId === step.id)?.failure
      return {
        step: stepName(step.name),
        error: clip(step.errorMessage, maxError),
        ...(step.errorTrace && traces++ < 5 && { trace: clip(step.errorTrace, maxError) }),
        ...(reason && {
          likelyCause: failureLabels[reason.kind],
          whatHappened: reason.happened,
          why: reason.why,
          next: reason.next,
        }),
      }
    })
    return {
      scenarioId: row.testCase.id,
      title: row.testCase.title,
      suite: row.testSuite?.name,
      result: row.result === 'UNTESTED' ? 'NO_RESULT' : row.result,
      ...(steps?.length && { failedSteps: steps }),
      ...(reported?.hooks.length && {
        failedSetupOrCleanup: reported.hooks.map(hook => ({
          when: hook.keyword,
          error: clip(hook.errorMessage, maxError),
        })),
      }),
    }
  })
  const failed = scenarios.filter(row => row.result === 'FAILED')
  return {
    evidence: {
      ...describeRun(run),
      baseUrl: run.environment.baseUrl,
      browser: run.browserEngine,
      evidence: run.evidenceHealth,
      scenarioCounts: total,
      scenarios,
      ...(total.total > cases.length && { scenariosNotListed: total.total - cases.length }),
    },
    text: [
      `${runTitle(run)}. ${run.status === 'COMPLETED' ? `Result: ${run.result.toLowerCase()}` : `Status: ${run.status.toLowerCase()}`}. ${countsText(total)}`,
      ...(failed.length
        ? [
            `Failed: ${failed
              .slice(0, 5)
              .map(row => row.title)
              .join(', ')}${failed.length > 5 ? ` and ${failed.length - 5} more` : ''}.`,
          ]
        : []),
    ].join('\n'),
    records: [link(run), ...(reports[0] ? [{ kind: 'REPORT' as const, id: reports[0].id, title: 'Open report' }] : [])],
  }
}

export async function readRunLog(
  targetProjectId: string,
  reference: string,
  part: 'end' | 'errors',
  client: PrismaClient = prisma,
): Promise<Insight> {
  const run = await findRun(targetProjectId, reference, client)
  if (!run) return { text: 'No matching run in this project.', records: [], evidence: { found: false } }
  const records = [link(run)]
  try {
    const entries = await getTestRunLogsService(run.runId, targetProjectId, undefined, client)
    const chosen = part === 'errors' ? entries.filter(entry => entry.type === 'stderr') : entries
    const lines = chosen.map(entry => entry.message.replaceAll('\\n', '\n')).join('\n')
    return {
      evidence: { ...describeRun(run), part, earlierLinesLeftOut: lines.length > maxLog, log: lines.slice(-maxLog) },
      text: lines
        ? `Read the log of ${runTitle(run)}. Open the run to see it.`
        : `${runTitle(run)} has no such log lines.`,
      records,
    }
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
    return { text: `The log of ${runTitle(run)} is unavailable.`, records, evidence: { log: 'unavailable' } }
  }
}

export type ScenarioFilter = {
  name: string
  suite: string
  status: 'any' | 'last_failed' | 'never_run' | 'sometimes_fails'
  sort: 'name' | 'most_failures' | 'recently_run'
  limit: number
}

export async function listTestScenarios(
  targetProjectId: string,
  { name, suite, status, sort, limit }: ScenarioFilter,
  client: PrismaClient = prisma,
): Promise<Insight> {
  const rows = await client.testCase.findMany({
    where: {
      targetProjectId,
      archivedAt: null,
      ...(name && { title: { contains: name } }),
      ...(suite && { TestSuite: { some: { targetProjectId, archivedAt: null, name: { contains: suite } } } }),
    },
    orderBy: [{ title: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      TestSuite: { where: { targetProjectId, archivedAt: null }, select: { name: true } },
      TestRunTestCase: {
        where: { testRun: { targetProjectId }, result: { not: 'UNTESTED' } },
        orderBy: [{ testRun: { startedAt: 'desc' } }, { id: 'desc' }],
        take: 100,
        select: { result: true, testRun: { select: { startedAt: true } } },
      },
    },
  })
  const all = rows.map(row => {
    const results = row.TestRunTestCase
    const failed = results.filter(item => item.result === 'FAILED').length
    return {
      ranAt: results[0]?.testRun.startedAt.getTime() ?? 0,
      scenario: {
        scenarioId: row.id,
        title: row.title,
        suites: row.TestSuite.map(item => item.name),
        timesRun: results.length,
        passed: results.length - failed,
        failed,
        lastResult: results[0]?.result ?? 'NEVER_RUN',
        lastRun: results[0] ? formatDateTime(results[0].testRun.startedAt) : null,
      },
    }
  })
  const matching = all.filter(({ scenario }) => {
    if (status === 'last_failed') return scenario.lastResult === 'FAILED'
    if (status === 'never_run') return !scenario.timesRun
    if (status === 'sometimes_fails') return scenario.passed > 0 && scenario.failed > 0
    return true
  })
  if (sort === 'most_failures') matching.sort((a, b) => b.scenario.failed - a.scenario.failed)
  if (sort === 'recently_run') matching.sort((a, b) => b.ranAt - a.ranAt)
  const shown = matching.slice(0, limit).map(({ scenario }) => scenario)
  return {
    evidence: { matchingScenarios: matching.length, countsCoverLatestResults: 100, scenarios: shown },
    text: shown.length
      ? `Found ${plural(matching.length, 'test scenario')}: ${shown
          .slice(0, 5)
          .map(item => item.title)
          .join(', ')}${matching.length > 5 ? ` and ${matching.length - 5} more` : ''}.`
      : 'No test scenarios match in this project.',
    records: shown
      .slice(0, maxLinks)
      .map(item => ({ kind: 'TEST_CASE', id: item.scenarioId, title: item.title.slice(0, 512) || 'Untitled' })),
  }
}

export async function readTestScenario(
  targetProjectId: string,
  scenario: string,
  client: PrismaClient = prisma,
): Promise<Insight> {
  const reference = scenario.trim()
  const select = {
    id: true,
    title: true,
    description: true,
    archivedAt: true,
    steps: { orderBy: { order: 'asc' }, select: { gherkinStep: true } },
    TestSuite: { where: { targetProjectId }, select: { name: true } },
    tags: { select: { name: true } },
    TestRunTestCase: {
      where: { testRun: { targetProjectId } },
      orderBy: [{ testRun: { startedAt: 'desc' } }, { id: 'desc' }],
      take: 10,
      select: {
        result: true,
        testRun: { select: { id: true, startedAt: true, environment: { select: { name: true } } } },
      },
    },
  } satisfies Prisma.TestCaseSelect
  const find = (title: Prisma.TestCaseWhereInput) =>
    client.testCase.findMany({ where: { targetProjectId, ...title }, orderBy: { id: 'asc' }, take: 6, select })
  const exact = await find({ OR: [{ id: reference }, { title: reference }] })
  const matches = exact.length ? exact : await find({ archivedAt: null, title: { contains: reference } })
  const records = matches
    .slice(0, maxLinks)
    .map(
      row =>
        ({ kind: 'TEST_CASE', id: row.id, title: row.title.slice(0, 512) || 'Untitled' }) satisfies ConversationRecord,
    )
  const [row] = matches
  if (!row) return { text: 'No matching test scenario in this project.', records, evidence: { found: false } }
  if (matches.length > 1)
    return {
      text: 'Several test scenarios match. Choose one below.',
      records,
      evidence: { severalMatch: matches.map(({ id, title }) => ({ scenarioId: id, title })) },
    }
  const names = await readLocatorNames(row.steps, targetProjectId)
  const steps = row.steps.map(step => nameLocatorsInText(step.gherkinStep, names))
  return {
    evidence: {
      scenarioId: row.id,
      title: row.title,
      description: row.description,
      archived: Boolean(row.archivedAt),
      suites: row.TestSuite.map(item => item.name),
      tags: row.tags.map(item => item.name),
      steps,
      latestResults: row.TestRunTestCase.map(item => ({
        result: item.result === 'UNTESTED' ? 'NO_RESULT' : item.result,
        when: formatDateTime(item.testRun.startedAt),
        environment: item.testRun.environment.name,
        runId: item.testRun.id,
      })),
    },
    text: [
      `${row.title} has ${plural(steps.length, 'step')}.`,
      ...steps.map((step, index) => `${index + 1}. ${step}`),
    ].join('\n'),
    records,
  }
}

export async function readProjectOverview(targetProjectId: string, client: PrismaClient = prisma): Promise<Insight> {
  const active = { targetProjectId, archivedAt: null }
  const [project, scenarios, runs, suites, environments, journeys] = await Promise.all([
    client.targetProject.findUniqueOrThrow({ where: { id: targetProjectId }, select: { displayName: true } }),
    client.testCase.count({ where: active }),
    client.testRun.count({ where: { targetProjectId } }),
    client.testSuite.findMany({
      where: active,
      orderBy: { name: 'asc' },
      take: maxCases,
      select: {
        name: true,
        description: true,
        module: { select: { name: true } },
        _count: { select: { testCases: { where: { archivedAt: null } } } },
      },
    }),
    client.environment.findMany({
      where: active,
      orderBy: { name: 'asc' },
      take: 50,
      select: { name: true, baseUrl: true, _count: { select: { testRuns: true } } },
    }),
    client.qualityJourney.findMany({
      where: { targetProjectId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        stage: true,
        status: true,
        createdAt: true,
        sourceDraft: { select: { conversation: { select: { title: true } } } },
      },
    }),
  ])
  return {
    evidence: {
      project: project.displayName,
      now: formatDateTime(new Date()),
      savedScenarios: scenarios,
      runs,
      suites: suites.map(row => ({
        name: row.name,
        description: clip(row.description, 200),
        module: row.module.name,
        scenarios: row._count.testCases,
      })),
      environments: environments.map(row => ({ name: row.name, baseUrl: row.baseUrl, runs: row._count.testRuns })),
      newestJourneys: journeys.map(row => ({
        journeyId: row.id,
        title: row.sourceDraft?.conversation?.title,
        stage: row.stage,
        status: row.status,
        started: formatDateTime(row.createdAt),
      })),
    },
    text: `${project.displayName} has ${plural(scenarios, 'saved test scenario')}, ${plural(suites.length, 'suite')}, ${plural(environments.length, 'environment')} and ${plural(runs, 'run')}.`,
    records: [{ kind: 'TEST_CASE', id: targetProjectId, destination: 'list', title: 'Open Test scenarios' }],
  }
}

/** Answer “What happened to the run?” when nothing in the chat says which run it is. */
export async function answerNewestRun(targetProjectId: string, journeyId?: string) {
  const { text, records } = await readTestRun(targetProjectId, 'latest', prisma, journeyId)
  return records.length
    ? { content: `The newest run is ${text}`, records }
    : { content: journeyId ? 'This Journey has no test runs yet.' : 'This project has no test runs yet.', records }
}
