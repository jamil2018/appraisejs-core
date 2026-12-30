// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { generatedLines } from './journey-runtime-files'
import { closingTests } from './journey-test-scope'
import { JourneyFinalReport } from './journey-final-report'
import { expect, it, vi } from 'vitest'
import { hashQualityJourneyExecutionValue as hash, type QualityJourneyTriageReport } from '@/lib/quality-journey'
import type { ConversationJourneyEvidenceRun as Run } from '@/services/conversation/conversation-journey-evidence'
import type { TriageInput } from '@/services/coordinator/quality-journey-triage-input'
import { savedBrief, projectRequirements, readJourneyFinalReport } from '@/services/coordinator/journey-final-report'

vi.mock('@/components/quality-journey/template-provenance', () => ({
  TemplateProvenance: ({ projectId, journeyId }: { projectId: string; journeyId: string }) => (
    <section aria-label="Journey configuration">
      {projectId}/{journeyId}
    </section>
  ),
}))

function attempt(executionCycleId: string, revisionId: string, statement: string, selection: string[]) {
  const requirements = [
    { requirementId: 'confirmation', statement },
    { requirementId: 'total', statement: 'Show the total.' },
  ]
  const scenarios = requirements.map(({ requirementId }, criterionIndex) => ({
    artifactId: requirementId,
    revisionId: requirementId + '-' + revisionId,
    contentHash: 'fixture',
    assertionSteps: [[0]],
    intent: {
      steps: [{ action: 'Check the ' + requirementId, expected: requirements[criterionIndex].statement }],
      requirementIds: [requirementId],
      coverageChecks: [
        {
          criterionIndex,
          actionStepIndex: 0,
          assertionStepIndex: 0,
          wouldFailIf: 'The expected ' + requirementId + ' is missing.',
        },
      ],
    },
  }))
  const runs: Run[] = scenarios
    .filter(s => selection.includes(s.artifactId))
    .map(s => {
      const id = executionCycleId + '-' + s.artifactId
      return {
        executionCycleId,
        testRunId: id,
        runId: id,
        status: 'COMPLETED',
        result: 'PASSED',
        title: s.artifactId,
        outcome: 'PASSED',
        reason: null,
        evidenceReceiptId: id,
        receiptHash: id,
        reportId: id,
        reportHref: '/reports/' + id,
        steps: [
          {
            id,
            label: 'Then check the result',
            status: 'PASSED',
            errorMessage: null,
            reportHref: '/reports/' + id + '?step=' + id,
          },
        ],
      }
    })
  const input: TriageInput = {
    journeyId: 'checkout',
    targetProjectId: 'project',
    cycleId: 'cycle',
    executionCycleId,
    analysis: { artifactId: 'approval', revisionId, contentHash: 'fixture', content: { requirements } },
    scenarios,
    runs: runs.map(r => ({
      testRunId: r.testRunId,
      runId: r.runId,
      scenarioRevisionId: r.title + '-' + revisionId,
      evidenceReceiptId: r.testRunId,
      receiptHash: r.testRunId,
      evidence: { result: r.result, status: r.status, evidenceHealth: 'valid', missingArtifacts: [] },
    })),
  }
  const report: QualityJourneyTriageReport = {
    schemaVersion: 'appraise.quality-journey/v1',
    reportRevisionId: executionCycleId,
    executionCycleId,
    cycleId: 'cycle',
    inputHash: 'fixture',
    summary: 'Fixture',
    findings: [],
    recommendations: ['Review the results.'],
    residualRisks: [],
    coverage: requirements.map(({ requirementId }, i) => {
      const run = runs.find(r => r.title === requirementId)
      return {
        requirementId,
        scenarioRevisionIds: [scenarios[i].revisionId],
        testRunIds: run ? [run.testRunId] : [],
        outcome: run ? 'PASSED' : 'NOT_EVALUATED',
        rationale: 'Reviewed',
        verifiedChecks: run
          ? [{ criterionIndex: i, testRunId: run.testRunId, reportStepIndex: 0, observation: 'Recorded check' }]
          : [],
      }
    }),
  }
  return { input, report, runs }
}

it('keeps a confirmation-only pass on its old approval even when a requirement ID is reused', () => {
  const old = attempt('first', 'r1', 'Show confirmation.', ['confirmation'])
  const revised = attempt('second', 'r2', 'Show order #1042.', ['confirmation'])
  expect(projectRequirements(old, old.runs)[0]).toMatchObject({ statement: 'Show confirmation.', outcome: 'Passed' })
  expect(projectRequirements(revised, old.runs)[0]).toMatchObject({
    statement: 'Show order #1042.',
    outcome: 'Unverified',
    scenarios: [{ checks: [] }],
  })
})

it('keeps both attempts reachable and leaves omitted requirements uncredited on a selective retry', () => {
  const original = attempt('original', 'r1', 'Show confirmation.', ['confirmation', 'total'])
  const retry = attempt('retry', 'r1', 'Show confirmation.', ['total'])
  const runs = [...original.runs, ...retry.runs]
  const before = projectRequirements(original, runs)
  const after = projectRequirements(retry, runs)
  expect(before.map(r => r.outcome)).toEqual(['Passed', 'Passed'])
  expect(after.map(r => r.outcome)).toEqual(['Not run', 'Passed'])
  expect(before[1].scenarios[0].run?.reportHref).toBe('/reports/original-total')
  expect(after[1].scenarios[0].run?.reportHref).toBe('/reports/retry-total')
  expect(after[0].scenarios[0].run).toBeNull()
})

it('does not upgrade missing, skipped or uncorroborated steps to a requirement pass', () => {
  const data = attempt('first', 'r1', 'Show confirmation.', ['confirmation'])
  const run = data.runs[0]
  expect(projectRequirements(data, [{ ...run, steps: [] }])[0].outcome).toBe('Unverified')
  expect(projectRequirements(data, [{ ...run, outcome: 'SKIPPED' }])[0].outcome).toBe('Skipped')
  expect(projectRequirements(data, [{ ...run, receiptHash: 'other' }])[0].outcome).toBe('Unverified')
})

const mocks = vi.hoisted(() => ({ find: vi.fn(), read: vi.fn(), summary: vi.fn() }))
vi.mock('@/config/db-config', () => ({ default: { qualityJourney: { findFirst: mocks.find } } }))
vi.mock('@/services/conversation/conversation-journey-evidence', () => ({ readJourneyRunEvidence: mocks.read }))
vi.mock('@/services/test-run/run-evidence-summary-service', () => ({ summarizeRunEvidence: mocks.summary }))

function published({ input, report, runs }: ReturnType<typeof attempt>, revision: number) {
  const { executionCycleId: id, analysis, journeyId } = input
  analysis.contentHash = hash(analysis.content)
  const inputHash = hash(input)
  report.inputHash = inputHash
  const contentHash = hash({ report, source: input })
  return {
    approval: {
      artifactRevisionId: analysis.revisionId,
      revision,
      contentHash: analysis.contentHash,
      artifactId: analysis.artifactId,
      decision: { id: 'decision-' + revision },
    },
    cycle: {
      id,
      cycleId: input.cycleId,
      startedAt: new Date(revision * 10000),
      predecessorExecutionCycleId: null,
      status: 'COMPLETED',
      testRuns: runs.map(r => ({
        testRunId: r.testRunId,
        testRun: {
          runtimeCapsuleExecutionAttempt: {
            startedAt: new Date(revision * 10000),
            completedAt: new Date(revision * 10000 + 2000),
          },
          result: r.result,
          browserEngine: 'CHROMIUM',
          reports: [{ id: r.reportId }],
        },
      })),
    },
    row: {
      id,
      contentHash,
      reportJson: JSON.stringify(report),
      assignment: { inputJson: JSON.stringify(input), inputHash, executionCycleId: id, journeyId },
    },
    runs,
  }
}

function failedTotal() {
  const data = attempt('first', 'r1', 'Show confirmation.', ['confirmation', 'total'])
  const run = data.runs[1]
  const selected = data.input.runs[1]
  run.result = 'FAILED'
  run.outcome = 'FAILED'
  run.steps[0].status = 'FAILED'
  selected.evidence.result = 'FAILED'
  data.report.coverage[1].outcome = 'FAILED'
  data.report.coverage[1].verifiedChecks = []
  data.report.findings.push({
    findingId: 'wrong-total',
    testRunId: run.testRunId,
    scenarioRevisionId: selected.scenarioRevisionId,
    evidenceReceiptId: selected.evidenceReceiptId,
    requirementIds: ['total'],
    kind: 'TARGET_DEFECT',
    targetOutcome: 'FAILED',
    confidence: 'HIGH',
    unresolved: false,
    rationale: 'Total missing.',
    competingHypotheses: [],
    postmortem: {
      observation: 'The total was missing.',
      expectedBehavior: 'Show the total.',
      causalAnalysis: 'The summary was blank.',
      nextAction: 'Check the summary.',
    },
  })
  return data
}

it('binds the exact closure instead of array order and isolates approval and evidence by cycle', async () => {
  const first = failedTotal()
  first.input.analysis.content.obligations = [
    { requirementId: 'total', statement: 'Show the total.', acceptanceSignals: ['The total is $12.'] },
  ]
  const original = published(first, 1)
  const retry = published(attempt('second', 'r2', 'Show order #1042.', ['total']), 2)
  const scope = { journeyId: 'checkout', targetProjectId: 'project' }
  const closedAt = '2026-01-01T00:00:00.000Z'
  const receipt = {
    schemaVersion: 'appraise.quality-journey/v1',
    journeyId: 'checkout',
    cycleId: 'cycle',
    closureId: 'closed',
    actorId: 'USER',
    closedAt,
    decision: 'RISK_ACCEPTED',
    reportRevision: {
      artifactId: 'second',
      revisionId: 'second',
      kind: 'TEST_REPORT_ANALYSIS_REVISION',
      contentHash: retry.row.contentHash,
    },
    unresolvedItems: [{ itemId: 'omitted', summary: 'Order number was not checked.', artifactRefs: [] }],
    riskAcceptance: { rationale: 'Review separately.', acceptedItemIds: ['omitted'], acceptedAt: closedAt },
  }
  const closure = {
    id: 'closed',
    cycleId: 'cycle',
    contentHash: hash(receipt),
    reportRevisionId: 'second',
    reportHash: retry.row.contentHash,
    closureJson: JSON.stringify(receipt),
  }
  mocks.find.mockResolvedValue({
    closure,
    revisions: [],
    automationMaterializations: ['total-r2', 'confirmation-r2', 'confirmation-r1'].map(id => ({
      status: 'MATERIALIZED',
      cycleId: 'cycle',
      scenarioContentHash: 'fixture',
      scenarioRevisionId: id,
      testCaseId: 'case-' + id,
    })),
    triageReports: [original.row, retry.row],
    analysisRevisions: [original.approval, retry.approval],
    executionCycles: [original.cycle, { ...retry.cycle, predecessorExecutionCycleId: original.cycle.id }],
  })
  mocks.read.mockImplementation(({ executionCycleId }) => (executionCycleId === 'first' ? original : retry))
  mocks.summary.mockResolvedValue({ reportByteVerification: 'verified', evidenceHealth: 'valid' })
  const result = await readJourneyFinalReport(scope)
  expect(mocks.find).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: 'checkout', targetProjectId: 'project', stage: 'CLOSED' } }),
  )
  expect(result?.current.approval?.revision).toBe(2)
  expect(result?.current.requirements.map(r => r.outcome)).toEqual(['Not run', 'Passed'])
  expect(result?.history[0].approval?.revision).toBe(1)
  expect(result?.history[0].requirements[0]).toMatchObject({ statement: 'Show confirmation.', outcome: 'Passed' })
  if (!result) throw new Error('missing report')
  expect(closingTests(result)).toMatchObject({ generated: 2, passed: 1, failed: 0, notRun: 1 })
  const current = result.current
  const shared = { ...current, requirements: [...current.requirements, current.requirements[1]] }
  expect(closingTests({ ...result, current: shared })).toMatchObject({ generated: 2, passed: 1 })
  const stale = result.generated.map(g => ({ ...g, scenarioContentHash: 'stale' }))
  expect(closingTests({ ...result, generated: stale })).toMatchObject({
    generated: null,
    passed: null,
    failed: null,
    missing: 2,
  })
  // Exercise the same server component with synthetic approved histories.
  render(await JourneyFinalReport({ projectId: scope.targetProjectId, journeyId: scope.journeyId }))
  const verdict = screen.getByRole('region', { name: 'Result' })
  expect(within(verdict).getByRole('heading', { name: '1 of 2 requirements not confirmed' })).toBeVisible()
  expect(verdict).toHaveTextContent('1 passed')
  expect(verdict).toHaveTextContent('1 not run')
  expect(screen.getByRole('region', { name: 'Not confirmed' })).toHaveTextContent('Show order #1042.')
  const risks = screen.getByText('Closed with risks accepted · 1 open item')
  expect(screen.getByText('Order number was not checked.')).not.toBeVisible()
  await userEvent.click(risks)
  expect(screen.getByText('Order number was not checked.')).toBeVisible()
  // An earlier failure belongs to the history, not to this result.
  expect(screen.queryByRole('region', { name: 'What failed' })).toBeNull()
  const checked = screen.getByRole('region', { name: 'Requirements and tests' })
  expect(within(checked).getByText('Show order #1042.').closest('summary')).toHaveTextContent('Not run')

  const history = screen.getByRole('region', { name: 'Execution history' })
  expect(within(history).getByText('Summed runner time · 6.00 s')).not.toBeVisible()
  await userEvent.click(within(history).getByText('Execution history'))
  expect(within(history).getByText(/3 runs started .*1 retry cycle started/)).toBeVisible()
  expect(within(history).getByText('Summed runner time · 6.00 s')).toBeVisible()
  expect(within(history).getByText('Elapsed · 12.00 s')).toBeVisible()
  expect(history).toHaveTextContent('Approved expectation · The total is $12.')
  expect(history).not.toHaveTextContent('1042')
  expect(history).toHaveTextContent('Review observation · The total was missing.')
  expect(within(history).getByRole('link', { name: 'Then check the result · failed' })).toHaveAttribute(
    'href',
    '/reports/first-total?step=first-total',
  )
  expect(within(history).getByText(/Retry of cycle 1/)).toBeVisible()
  expect(
    within(history)
      .getAllByRole('link', { name: 'Open Test Run Report' })
      .map(link => link.getAttribute('href')),
  ).toEqual([
    '/reports/first-confirmation?project=project',
    '/reports/first-total?project=project',
    '/reports/second-total?project=project',
  ])

  await userEvent.click(screen.getByText('Brief and approvals'))
  expect(screen.getByRole('region', { name: 'Journey configuration' })).toHaveTextContent('project/checkout')
  expect(screen.getByText('Original brief unavailable.')).toBeVisible()
  await userEvent.click(screen.getByText('Earlier approvals and evidence'))
  await userEvent.click(screen.getByText(/Revision 1 · first/))
  expect(screen.getByText('Show confirmation.').closest('summary')).toHaveTextContent('Passed')
  mocks.summary.mockResolvedValue({ reportByteVerification: 'missing' })
  const missing = await readJourneyFinalReport(scope)
  expect(missing?.current.requirements[1].outcome).toBe('Unverified')
  expect(missing && closingTests(missing)).toMatchObject({ passed: null, failed: null, unverified: 1 })
  closure.reportHash = original.row.contentHash
  expect(await readJourneyFinalReport(scope)).toBeNull()
})

it('shows what the review saw when an older failure has no plain-word reason', async () => {
  const only = published(failedTotal(), 1)
  const receipt = {
    schemaVersion: 'appraise.quality-journey/v1',
    journeyId: 'checkout',
    cycleId: 'cycle',
    closureId: 'closed',
    actorId: 'USER',
    closedAt: '2026-01-01T00:00:00.000Z',
    decision: 'RISK_ACCEPTED',
    reportRevision: {
      artifactId: 'first',
      revisionId: 'first',
      kind: 'TEST_REPORT_ANALYSIS_REVISION',
      contentHash: only.row.contentHash,
    },
    unresolvedItems: [
      { itemId: 'finding', summary: 'TARGET_DEFECT: Total missing.', artifactRefs: [] },
      { itemId: 'coverage', summary: 'FAILED: Total missing.', artifactRefs: [] },
    ],
    riskAcceptance: {
      rationale: 'Known.',
      acceptedItemIds: ['finding', 'coverage'],
      acceptedAt: '2026-01-01T00:00:00.000Z',
    },
  }
  mocks.find.mockResolvedValue({
    closure: {
      id: 'closed',
      cycleId: 'cycle',
      contentHash: hash(receipt),
      reportRevisionId: 'first',
      reportHash: only.row.contentHash,
      closureJson: JSON.stringify(receipt),
    },
    revisions: [],
    automationMaterializations: [],
    triageReports: [only.row],
    analysisRevisions: [only.approval],
    executionCycles: [only.cycle],
  })
  mocks.read.mockResolvedValue(only)
  mocks.summary.mockResolvedValue({ reportByteVerification: 'verified', evidenceHealth: 'valid' })
  render(await JourneyFinalReport({ projectId: 'project', journeyId: 'checkout' }))
  expect(screen.getByRole('heading', { name: '1 of 2 requirements failed' })).toBeVisible()
  const failure = within(screen.getByRole('region', { name: 'What failed' })).getByRole('article')
  expect(failure).toHaveTextContent('The total was missing.')
  expect(within(failure).getByRole('link', { name: 'Show me where' })).toHaveAttribute(
    'href',
    '/reports/first-total?step=first-total',
  )
  await userEvent.click(screen.getByText('Closed with risks accepted · 1 open item'))
  expect(screen.getByText('Total missing.')).toBeVisible()
})

it('retains the verified original objective separately from later approvals', () => {
  const content = { objective: 'Confirm the order.', context: 'Guest purchase.' }
  const row = { id: 'original', contentHash: hash(content), contentJson: JSON.stringify(content) }
  expect(savedBrief(row)).toEqual({ id: 'original', ...content })
  expect(savedBrief({ ...row, contentHash: 'invalid' })).toBeNull()
  expect(savedBrief({ ...row, contentJson: 'invalid' })).toBeNull()
})

it('requires a matching failed assertion and verified evidence before comparing a review finding', () => {
  const data = failedTotal()
  data.input.analysis.content.obligations = [
    { requirementId: 'total', statement: 'Show the total.', acceptanceSignals: ['The total is $12.'] },
  ]
  const projected = () => projectRequirements(data, data.runs)[1].scenarios[0]
  expect(projected().failedExpectations).toEqual(['The total is $12.'])
  data.input.scenarios[1].assertionSteps = [[1]]
  expect(projected().failedExpectations).toEqual([])
  data.runs[1].outcome = 'UNVERIFIED'
  expect(projected().finding).toBeUndefined()
})

it('withholds generated additions for missing bytes, ambiguous files and different generator nodes', () => {
  const id = 'authored_' + 'a'.repeat(64)
  const feature = { role: 'feature' as const, path: 'features/' + id + '.feature', size: 40, hash: 'fixture' }
  const binding = { ...feature, role: 'binding' as const, path: 'bindings/' + id + '.mjs' }
  const lines = [{ number: 5, text: '    Then Show receipt' }]
  expect(generatedLines([feature, binding], feature, lines)).toEqual(lines)
  expect(generatedLines([feature, binding], feature)).toBeUndefined()
  expect(generatedLines([feature, feature, binding], feature, lines)).toBeUndefined()
  expect(generatedLines([feature, { ...binding, path: 'bindings/other.mjs' }], feature, lines)).toBeUndefined()
})
