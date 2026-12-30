import type { Prisma, PrismaClient } from '@prisma/client'
import { coverageSuccessors } from '@/services/reconciliation/coverage-review'
import prisma from '@/config/db-config'
import { formatDateTime } from '@/lib/utils'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'

// Keep compound questions for the provider. The local shortcut covers simple read-only requests.
export function featureResultsRequest(content: string) {
  const question = content
    .trim()
    .replace(/[.?!]+$/, '')
    .replace(/,? and (?:let me know|tell me) how (?:it|they) went$/i, '')
  const match =
    /^(?:(?:please |can you |could you )?(?:check|show me|show|get|summarize|find|what were|what are) )?(?:the )?(?:latest|last|most recent) (?:test |run )?results (?:on|for|of) (?:the )?(.+?)$/i.exec(
      question,
    )
  const feature = match?.[1].replace(/ (?:feature|tests?)$/i, '').trim()
  if (
    !feature ||
    feature.length > 120 ||
    /[,;?!]|\b(?:and|or|then|in|from|compare|with|yesterday|today|last|since)\b/i.test(feature)
  )
    return
  return feature
}

const runLimit = 25
const caseLimit = 200
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()

export async function answerFeatureResults(
  targetProjectId: string,
  query: string,
  projectName = '',
  client: PrismaClient = prisma,
) {
  const records: ConversationRecord[] = []
  const project = await client.targetProject.findUniqueOrThrow({
    where: { id: targetProjectId },
    select: { displayName: true },
  })
  const name = project.displayName
  if (projectName && normalize(projectName) !== normalize(name))
    return { content: `This chat is in “${name}”. Select “${projectName}” to check its results.`, records }
  let term = normalize(query)
  const prefix = normalize(name) + ' '
  if (!projectName && term.startsWith(prefix)) term = term.slice(prefix.length)
  if (!term || (/[%_]/.test(term) && !/[\p{L}\p{N}]/u.test(term)))
    return { content: 'Which feature or suite should I look up?', records }
  const label = `“${term}” in ${name}`
  const contains = { contains: term }
  const scopedReport = { targetProjectId, testRun: { targetProjectId } }
  const matchedCase: Prisma.TestRunTestCaseWhereInput = {
    testCase: { targetProjectId },
    OR: [
      { testCase: { title: contains } },
      { testSuite: { targetProjectId, OR: [{ name: contains }, { module: { targetProjectId, name: contains } }] } },
      {
        reportTestCases: {
          some: {
            report: scopedReport,
            reportScenario: {
              reportFeature: { report: scopedReport },
              OR: [{ name: contains }, { reportFeature: { name: contains } }],
            },
          },
        },
      },
    ],
  }
  const cycleScope = { targetProjectId, journey: { targetProjectId } }
  const filter: Prisma.TestRunWhereInput = {
    targetProjectId,
    OR: [
      { name: contains },
      { reports: { some: { targetProjectId, name: contains } } },
      { testCases: { some: matchedCase } },
      {
        qualityJourneyExecutionBinding: {
          executionCycle: {
            targetProjectId,
            journey: {
              targetProjectId,
              sourceDraft: { targetProjectId, conversation: { targetProjectId, title: contains } },
            },
          },
        },
      },
    ],
  }
  // SQL narrows the search. Check word boundaries before choosing the newest run (e.g. search vs research).
  const pattern = new RegExp(
    '(?:^|[^\\p{L}\\p{N}])' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^\\p{L}\\p{N}])',
    'iu',
  )
  const matches = (value?: string | null) => !!value && pattern.test(value)
  const load = async (where: Prisma.TestRunWhereInput) =>
    client.testRun.findMany({
      where,
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: runLimit + 1,
      select: {
        id: true,
        runId: true,
        name: true,
        startedAt: true,
        status: true,
        result: true,
        reports: {
          where: { targetProjectId },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, name: true },
        },
        qualityJourneyExecutionBinding: {
          select: {
            executionCycle: {
              select: {
                id: true,
                targetProjectId: true,
                journey: {
                  select: {
                    id: true,
                    targetProjectId: true,
                    sourceDraft: {
                      select: {
                        targetProjectId: true,
                        conversation: { select: { targetProjectId: true, title: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        testCases: {
          where: matchedCase,
          take: caseLimit + 1,
          select: {
            id: true,
            result: true,
            testCase: { select: { id: true, title: true } },
            testSuite: {
              select: { name: true, targetProjectId: true, module: { select: { name: true, targetProjectId: true } } },
            },
            reportTestCases: {
              where: { report: scopedReport, reportScenario: { reportFeature: { report: scopedReport } } },
              take: 5,
              select: {
                report: { select: { testRunId: true } },
                reportScenario: { select: { name: true, reportFeature: { select: { name: true } } } },
              },
            },
          },
        },
      },
    })
  type Run = Awaited<ReturnType<typeof load>>[number]
  function inspect(run: Run) {
    const cycle = run.qualityJourneyExecutionBinding?.executionCycle
    const scoped =
      cycle?.targetProjectId === targetProjectId && cycle.journey.targetProjectId === targetProjectId
        ? cycle
        : undefined
    const draft = scoped?.journey.sourceDraft
    const conversation = draft?.targetProjectId === targetProjectId ? draft.conversation : undefined
    function caseMatches(item: Run['testCases'][number]) {
      const suite = item.testSuite?.targetProjectId === targetProjectId ? item.testSuite : undefined
      return (
        matches(item.testCase.title) ||
        matches(suite?.name) ||
        (suite?.module.targetProjectId === targetProjectId && matches(suite.module.name)) ||
        item.reportTestCases.some(
          link =>
            link.report.testRunId === run.id &&
            (matches(link.reportScenario?.name) || matches(link.reportScenario?.reportFeature.name)),
        )
      )
    }
    const cases = run.testCases.filter(caseMatches)
    function relevant() {
      return (
        cases.length ||
        matches(run.name) ||
        run.reports.some(report => matches(report.name)) ||
        (conversation?.targetProjectId === targetProjectId && matches(conversation.title))
      )
    }
    const relevantRun = relevant()
    return { run, cycle: scoped, cases, relevant: relevantRun }
  }
  const candidates = await load(filter)
  const latest = candidates.map(inspect).find(item => item.relevant)
  if (!latest)
    return {
      content:
        candidates.length > runLimit
          ? `Too many possible matches for ${label}. Try a more specific suite or scenario title.`
          : `I couldn't find a saved run matching ${label}. Check the selected project or try the module, suite or scenario name.`,
      records,
    }
  const { run, cycle } = latest
  const group = cycle
    ? (await load({ ...filter, qualityJourneyExecutionBinding: { executionCycle: { ...cycleScope, id: cycle.id } } }))
        .map(inspect)
        .filter(item => item.relevant)
    : [latest]
  if (!group.length) return { content: 'The saved results changed during lookup. Please try again.', records }
  const partial = group.length > runLimit || group.some(item => item.run.testCases.length > caseLimit)
  const selected = group.slice(0, runLimit)
  const cases = selected.flatMap(item => item.cases.slice(0, caseLimit))
  const failed = cases.filter(item => item.result === 'FAILED')
  const passed = cases.filter(item => item.result === 'PASSED').length
  // Follow only failed case links belonging to this run and project. Never select step text or logs.
  const failureLinks = selected
    .flatMap(({ run: r, cases: items }) =>
      items
        .filter(item => item.result === 'FAILED')
        .map(item => ({
          testRunTestCaseId: item.id,
          report: { targetProjectId, testRunId: r.id },
          reportScenario: { reportFeature: { report: { targetProjectId, testRunId: r.id } } },
        })),
    )
    .slice(0, 3)
  const failures = failureLinks.length
    ? await client.reportTestCase.findMany({
        where: { OR: failureLinks },
        take: 3,
        orderBy: { id: 'asc' },
        select: {
          reportId: true,
          reportScenario: {
            select: {
              reportFeature: { select: { reportId: true } },
              steps: {
                where: { status: 'FAILED', hidden: false },
                orderBy: { order: 'asc' },
                take: 1,
                select: { id: true, keyword: true },
              },
            },
          },
        },
      })
    : []
  const failure = failures.find(
    item => item.reportScenario?.reportFeature.reportId === item.reportId && item.reportScenario.steps.length,
  )
  const step = failure?.reportScenario?.steps[0]
  async function summarize() {
    const lines = [`Latest match for ${label} · ${formatDateTime(run.startedAt)}`]
    if (partial) lines.push('Partial results. Narrow the feature name to see a smaller set.')
    if (cases.length) {
      lines.push(
        `Matching tests across ${selected.length} ${selected.length === 1 ? 'run' : 'runs'}: ${passed} passed, ${failed.length} failed, ${cases.length - passed - failed.length} untested.`,
      )
      if (failed.length)
        lines.push(
          'Failed: ' +
            failed
              .slice(0, 3)
              .map(item => item.testCase.title.slice(0, 100))
              .join(', '),
        )
    } else
      lines.push(
        'Only the run, report or Journey title matched. No individual test result could be attributed to this feature.',
      )
    lines.push(
      'Whole-run status: ' +
        [...new Set(selected.map(({ run: r }) => (r.status === 'COMPLETED' ? r.result : r.status)))].join(', ') +
        '.',
    )
    function addFailure() {
      if (failure && step) {
        lines.push('The report links a failed ' + step.keyword + ' step. Open it for details.')
        records.push({ kind: 'REPORT', id: failure.reportId, reportStepId: step.id, title: 'Open failed step' })
      }
    }
    addFailure()
    async function addSuccessors() {
      const successors = await coverageSuccessors(
        client,
        targetProjectId,
        cases.map(c => c.testCase.id),
      )
      if (successors.length) {
        lines.push(
          'These historical results include superseded coverage. For the current behavior, review ' +
            successors
              .slice(0, 2)
              .map(c => c.title.slice(0, 100))
              .join(', ') +
            '.',
        )
        for (const successor of successors.slice(0, 2))
          records.push({
            kind: 'TEST_CASE',
            id: successor.id,
            title: 'Current coverage · ' + successor.title.slice(0, 130),
          })
      }
    }
    await addSuccessors()
    function addRecords() {
      if (cycle) records.push({ kind: 'QUALITY_JOURNEY', id: cycle.journey.id, title: 'Open Journey' })
      for (const { run: r } of selected) {
        if (records.length >= 8) break
        records.push({ kind: 'TEST_RUN', id: r.id, title: r.name.slice(0, 150) || 'Open run' })
        if (r.reports[0] && records.length < 8)
          records.push({ kind: 'REPORT', id: r.reports[0].id, title: 'Open report · ' + r.name.slice(0, 100) })
      }
    }
    addRecords()
    const checked = await Promise.all(
      selected.slice(0, 3).map(async ({ run: r }) => {
        if (r.status !== 'COMPLETED' || !r.reports.length) return false
        const evidence = await summarizeRunEvidence(r.runId, client, undefined, { id: r.id, targetProjectId }).catch(
          () => undefined,
        )
        return evidence?.completed && evidence.grade === 'valid' && evidence.reportByteVerification === 'verified'
      }),
    )
    lines.push(
      checked.length === selected.length && checked.length && checked.every(Boolean)
        ? 'Report evidence verified.'
        : 'Recorded results only. Report evidence is missing, pending or not fully verified.',
    )
    return { content: lines.join('\n'), records }
  }
  return summarize()
}
