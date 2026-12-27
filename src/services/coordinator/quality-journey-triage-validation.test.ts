import { describe, expect, it } from 'vitest'
import type { QualityJourneyTriageReport } from '@/lib/quality-journey'
import type { TriageInput } from './quality-journey-triage-input'
import { validateQualityJourneyTriageReport } from './quality-journey-triage-validation'
import { composeOperatorReport, reviewSealedRuns } from './app-managed-operator-triage'
import { triageInputArtifacts } from './quality-journey-triage-input'
import { sealedScenarioResults } from './quality-journey-triage-members'

const digest = (character: string) => `sha256:${character.repeat(64)}`

function input(): TriageInput {
  return {
    journeyId: 'journey-1',
    targetProjectId: 'target-1',
    executionCycleId: 'execution-cycle-1',
    cycleId: 'cycle-1',
    analysis: {
      artifactId: 'analysis-1',
      revisionId: 'analysis-r1',
      contentHash: digest('a'),
      content: {
        requirements: [
          { requirementId: 'REQ-PASS', statement: 'A completed order is confirmed.' },
          { requirementId: 'REQ-FAIL', statement: 'A failed confirmation is attributed.' },
        ],
      },
    },
    scenarios: [
      {
        artifactId: 'scenario-pass',
        revisionId: 'scenario-pass-r1',
        assertionSteps: [[0]],
        contentHash: digest('b'),
        intent: {
          requirementIds: ['REQ-PASS'],
          steps: [{ action: 'Check the confirmation', expected: 'Order confirmed' }],
          coverageChecks: [
            {
              criterionIndex: 0,
              actionStepIndex: 0,
              assertionStepIndex: 0,
              wouldFailIf: 'The receipt lacks the order confirmation.',
            },
          ],
        },
      },
      {
        artifactId: 'scenario-fail',
        revisionId: 'scenario-fail-r1',
        contentHash: digest('c'),
        intent: { requirementIds: ['REQ-FAIL'] },
      },
    ],
    runs: [
      {
        testRunId: 'run-pass',
        runId: 'managed-pass',
        scenarioRevisionId: 'scenario-pass-r1',
        evidenceReceiptId: 'evidence-pass',
        receiptHash: digest('d'),
        evidence: { result: 'PASSED', status: 'COMPLETED', evidenceHealth: 'valid', missingArtifacts: [] },
      },
      {
        testRunId: 'run-fail',
        runId: 'managed-fail',
        scenarioRevisionId: 'scenario-fail-r1',
        evidenceReceiptId: 'evidence-fail',
        receiptHash: digest('e'),
        evidence: { result: 'FAILED', status: 'COMPLETED', evidenceHealth: 'valid', missingArtifacts: [] },
      },
    ],
  }
}

function report(): QualityJourneyTriageReport {
  return {
    schemaVersion: 'appraise.quality-journey/v1',
    reportRevisionId: 'report-r1',
    executionCycleId: 'execution-cycle-1',
    cycleId: 'cycle-1',
    inputHash: digest('f'),
    summary: 'The valid sealed failure is attributed to the target.',
    findings: [
      {
        findingId: 'finding-fail',
        testRunId: 'run-fail',
        evidenceReceiptId: 'evidence-fail',
        scenarioRevisionId: 'scenario-fail-r1',
        requirementIds: ['REQ-FAIL'],
        kind: 'TARGET_DEFECT',
        targetOutcome: 'FAILED',
        confidence: 'HIGH',
        rationale: 'The sealed trace reproduces the failed confirmation.',
        competingHypotheses: [],
        unresolved: false,
        postmortem: {
          observation: 'Confirmation was missing.',
          expectedBehavior: 'Confirmation is shown.',
          causalAnalysis: 'The target did not render confirmation.',
          nextAction: 'Correct target confirmation handling.',
        },
      },
    ],
    coverage: [
      {
        requirementId: 'REQ-PASS',
        scenarioRevisionIds: ['scenario-pass-r1'],
        testRunIds: ['run-pass'],
        outcome: 'PASSED',
        verifiedChecks: [
          {
            criterionIndex: 0,
            testRunId: 'run-pass',
            reportStepIndex: 0,
            observation: 'The receipt confirmed the order.',
          },
        ],
        rationale: 'The accepted scenario passed with complete evidence.',
      },
      {
        requirementId: 'REQ-FAIL',
        scenarioRevisionIds: ['scenario-fail-r1'],
        testRunIds: ['run-fail'],
        outcome: 'FAILED',
        rationale: 'The accepted scenario failed with complete evidence.',
      },
    ],
    residualRisks: ['The target correction needs a new execution cycle.'],
    recommendations: ['Correct confirmation handling and rerun the scenario.'],
  }
}

describe('Quality Journey triage report validation', () => {
  it('attributes mixed results to exact scenarios in one sealed run, independent of report order', () => {
    const frozen = input()
    for (const run of frozen.runs) {
      run.testRunId = 'shared'
      run.runId = 'managed'
      run.evidenceReceiptId = 'receipt'
      run.receiptHash = digest('d')
      run.testCaseId = 'case-' + run.scenarioRevisionId
    }
    const members = frozen.runs.map(r => ({
      preparedCapsuleId: 'prepared-' + r.scenarioRevisionId,
      testCaseId: r.testCaseId!,
      scenarioRevisionId: r.scenarioRevisionId,
      result: r.evidence.result,
    }))
    expect(sealedScenarioResults(members, members.toReversed())).toEqual(members)
    expect(sealedScenarioResults(members, [members[0], members[0]])).toBeUndefined()
    expect(
      sealedScenarioResults(members, [members[0], { ...members[1], testCaseId: members[0].testCaseId }]),
    ).toBeUndefined()
    const artifacts = triageInputArtifacts(frozen)
    expect(artifacts.filter(r => r.kind === 'TEST_RUN')).toHaveLength(1)
    expect(artifacts.filter(r => r.kind === 'EVIDENCE_RECEIPT')).toHaveLength(1)
    const elements = members.toReversed().map(row => ({
      name: 'Same title',
      tags: [{ name: '@tc_' + row.testCaseId }],
      steps: [{ name: row.testCaseId, keyword: 'Then', result: { status: row.result.toLowerCase() } }],
    }))
    const runs = reviewSealedRuns(frozen, [
      {
        receiptId: 'receipt',
        artifactKind: 'report',
        contentHash: digest('b'),
        size: 1,
        text: JSON.stringify([{ tags: [], elements }]),
      },
    ])
    expect(runs.map(r => r.steps.map(s => s.status))).toEqual([['passed'], ['failed']])
    const note = {
      testRunId: 'shared',
      scenarioRevisionId: members[1].scenarioRevisionId,
      kind: 'TARGET_DEFECT' as const,
      observation: 'Missing text',
      expectation: 'Text appears',
      nextAction: 'Fix the text',
    }
    const compiled = { ...report(), ...composeOperatorReport(frozen, runs, [note]) }
    expect(compiled.coverage.map(c => c.outcome)).toEqual(['PASSED', 'FAILED'])
    expect(compiled.findings).toHaveLength(1)
    expect(compiled.findings[0].scenarioRevisionId).toBe(members[1].scenarioRevisionId)
    validateQualityJourneyTriageReport(compiled, frozen)
    const ref = compiled.coverage[0].verifiedChecks![0]
    ref.scenarioRevisionId = members[1].scenarioRevisionId
    expect(() => validateQualityJourneyTriageReport(compiled, frozen)).toThrow('Coverage outcome')
    delete ref.scenarioRevisionId
    expect(() => validateQualityJourneyTriageReport(compiled, frozen)).toThrow('Coverage outcome')
    expect(() => composeOperatorReport(frozen, runs, [{ ...note, scenarioRevisionId: undefined }])).toThrow(
      'matching sealed failed test',
    )
  })
  it('retains two independent findings on a shared run and lists the run once for a shared requirement', () => {
    const frozen = input()
    frozen.scenarios[1].intent.requirementIds = ['REQ-PASS', 'REQ-FAIL']
    for (const run of frozen.runs) {
      run.testRunId = 'shared'
      run.evidenceReceiptId = 'receipt'
      run.testCaseId = run.scenarioRevisionId
      run.evidence.result = 'FAILED'
    }
    const elements = frozen.runs.map(run => ({
      name: 'Duplicate title',
      tags: [{ name: '@tc_' + run.testCaseId }],
      steps: [{ name: 'Assertion', keyword: 'Then', result: { status: 'failed' } }],
    }))
    const runs = reviewSealedRuns(frozen, [
      {
        receiptId: 'receipt',
        artifactKind: 'report',
        contentHash: digest('b'),
        size: 1,
        text: JSON.stringify([{ tags: [], elements }]),
      },
    ])
    const notes = runs.toReversed().map(run => ({
      testRunId: 'shared',
      scenarioRevisionId: run.scenarioRevisionId,
      kind: 'TARGET_DEFECT' as const,
      observation: run.scenarioRevisionId,
      expectation: 'Show confirmation',
      nextAction: 'Review confirmation',
    }))
    const compiled = { ...report(), ...composeOperatorReport(frozen, runs, notes) }
    expect(compiled.coverage[0].testRunIds).toEqual(['shared'])
    expect(compiled.findings.map(f => f.rationale)).toEqual(frozen.runs.map(run => run.scenarioRevisionId))
    expect(new Set(compiled.findings.map(f => f.findingId)).size).toBe(2)
    validateQualityJourneyTriageReport(compiled, frozen)
    expect(() =>
      validateQualityJourneyTriageReport({ ...compiled, findings: compiled.findings.slice(0, 1) }, frozen),
    ).toThrow('Every material outcome')
  })

  it('accepts exact lineage and derives passed and failed coverage from sealed runs', () => {
    expect(() => validateQualityJourneyTriageReport(report(), input())).not.toThrow()
  })

  it('rejects omitted or duplicate material attribution', () => {
    expect(() => validateQualityJourneyTriageReport({ ...report(), findings: [] }, input())).toThrow(
      'Every material outcome',
    )
    expect(() =>
      validateQualityJourneyTriageReport(
        { ...report(), findings: [report().findings[0]!, { ...report().findings[0]!, findingId: 'forged-duplicate' }] },
        input(),
      ),
    ).toThrow('Every material outcome')
  })

  it('rejects forged evidence, cross-scenario requirements, stale cycles, and target defects without valid sealed evidence', () => {
    const forgedEvidence = {
      ...report(),
      findings: [{ ...report().findings[0]!, evidenceReceiptId: 'evidence-forged' }],
    }
    expect(() => validateQualityJourneyTriageReport(forgedEvidence, input())).toThrow(
      'Finding run, evidence, scenario, or requirement linkage',
    )
    const crossScenario = {
      ...report(),
      findings: [{ ...report().findings[0]!, scenarioRevisionId: 'scenario-pass-r1', requirementIds: ['REQ-PASS'] }],
    }
    expect(() => validateQualityJourneyTriageReport(crossScenario, input())).toThrow(
      'Finding run, evidence, scenario, or requirement linkage',
    )
    expect(() => validateQualityJourneyTriageReport({ ...report(), executionCycleId: 'stale-cycle' }, input())).toThrow(
      'Report source cycle or predecessor',
    )

    const invalidEvidence = input()
    invalidEvidence.runs[1]!.evidence.evidenceHealth = 'invalid'
    expect(() => validateQualityJourneyTriageReport(report(), invalidEvidence)).toThrow(
      'A target defect requires a failed run with complete valid sealed evidence',
    )
  })

  it('rejects coverage claims and remediation that do not match the frozen scope', () => {
    expect(() =>
      validateQualityJourneyTriageReport(
        { ...report(), coverage: [{ ...report().coverage[0]!, outcome: 'FAILED' }, report().coverage[1]!] },
        input(),
      ),
    ).toThrow('Coverage outcome')
    expect(() =>
      validateQualityJourneyTriageReport(
        {
          ...report(),
          remediation: {
            kind: 'AUTOMATION_CORRECTION',
            findingIds: ['finding-fail'],
            scenarioRevisionIds: ['scenario-fail-r1'],
            scope: 'Change the step realization.',
          },
        },
        input(),
      ),
    ).toThrow('Automation remediation requires resolved automation-realization findings')
  })
})

it('rejects a passing Explore check as evidence of search, even with an approved requirement ID and sealed passing run', () => {
  const frozen = input()
  frozen.analysis.content.requirements[0].statement = 'Find posts by using the app search feature.'
  frozen.scenarios[0].intent.steps = [{ action: 'Find “Explore” on the page', expected: '“Explore” is visible.' }]
  const proposed = report()
  expect(() => validateQualityJourneyTriageReport(proposed, frozen)).toThrow('Coverage outcome')
  proposed.coverage.find(c => c.requirementId === 'REQ-PASS')!.outcome = 'NOT_EVALUATED'
  expect(() => validateQualityJourneyTriageReport(proposed, frozen)).not.toThrow()
})

it('requires a passing assertion from the right run and allows the reviewer to withhold credit', async () => {
  const { compileAppManagedTriageOutput } = await import('./app-managed-triage-contract')
  const frozen = input()
  frozen.scenarios[0].assertionSteps = [[1]]
  const runs = [
    {
      testRunId: 'run-pass',
      scenarioRevisionId: 'scenario-pass-r1',
      evidenceReceiptId: 'evidence-pass',
      title: 'Receipt',
      requirementIds: ['REQ-PASS'],
      passed: true,
      canAttributeTargetFailure: false,
      steps: [
        { name: 'Open page', status: 'passed', error: undefined },
        { name: 'Order confirmed', status: 'passed', error: undefined },
      ],
    },
  ]
  const draft = report()
  const content = {
    summary: draft.summary,
    coverage: draft.coverage,
    findings: draft.findings,
    residualRisks: draft.residualRisks,
    recommendations: draft.recommendations,
  }
  const compile = () =>
    compileAppManagedTriageOutput(
      { toolName: 'quality_journey_triage_submit', arguments: { idempotencyKey: 'review', report: content } },
      frozen,
      runs,
    ).arguments.report.coverage[0].outcome
  expect(compile()).toBe('NOT_EVALUATED')
  const row = draft.coverage[0]
  row.verifiedChecks![0].reportStepIndex = 1
  expect(compile()).toBe('PASSED')
  runs[0].steps[1].status = 'skipped'
  expect(compile()).toBe('NOT_EVALUATED')
  row.verifiedChecks![0].testRunId = 'run-fail'
  expect(() => validateQualityJourneyTriageReport(draft, frozen)).toThrow('Coverage outcome')
  row.verifiedChecks![0].testRunId = 'run-pass'
  row.outcome = 'NOT_EVALUATED'
  expect(() => validateQualityJourneyTriageReport(draft, frozen)).not.toThrow()
})

describe('a reviewer citing the assertions of a grouped run', () => {
  const observation = 'The message appeared.'
  async function review(checks: { criterionIndex: number; reportStepIndex: number; scenarioRevisionId?: string }[]) {
    const { compileAppManagedTriageOutput } = await import('./app-managed-triage-contract')
    const frozen = input()
    const messages = ['Shipping takes two days', 'Returns are free']
    const buttons = ['Shipping', 'Returns']
    frozen.analysis.content = {
      requirements: [{ requirementId: 'store', statement: 'Shoppers can read store information.' }],
      obligations: buttons.map((button, i) => ({
        requirementId: 'store',
        statement: `Click “${button}” in the main area.`,
        acceptanceSignals: [`“${messages[i]}” appears.`],
      })),
    }
    frozen.scenarios = buttons.map((button, criterionIndex) => ({
      artifactId: button,
      revisionId: button,
      contentHash: digest('b'),
      assertionSteps: [[1], [4, 5]],
      intent: {
        requirementIds: ['store'],
        steps: [
          { action: 'Open /demo as a visitor', expected: 'The browser reaches /demo.' },
          { action: `Click “${button}”`, expected: `“${messages[criterionIndex]}” is visible.` },
        ],
        coverageChecks: [
          { criterionIndex, actionStepIndex: 1, assertionStepIndex: 1, wouldFailIf: 'The message is missing.' },
        ],
      },
    }))
    frozen.runs = buttons.map(button => ({
      ...frozen.runs[0],
      testRunId: 'shared',
      scenarioRevisionId: button,
      testCaseId: button,
    }))
    const runs = buttons.map(button => ({
      testRunId: 'shared',
      scenarioRevisionId: button,
      evidenceReceiptId: 'evidence-pass',
      title: button,
      requirementIds: ['store'],
      passed: true,
      canAttributeTargetFailure: false,
      steps: Array.from({ length: 6 }, (_, i) => ({ name: `Step ${i}`, status: 'passed', error: undefined })),
    }))
    const { report: compiled } = compileAppManagedTriageOutput(
      {
        toolName: 'quality_journey_triage_submit',
        arguments: {
          idempotencyKey: 'review',
          report: {
            summary: 'Both messages appeared.',
            findings: [],
            residualRisks: [],
            recommendations: ['Keep both checks.'],
            coverage: [
              {
                requirementId: 'store',
                scenarioRevisionIds: buttons,
                testRunIds: ['shared'],
                outcome: 'PASSED',
                rationale: 'Both tests passed.',
                verifiedChecks: checks.map(check => ({ ...check, testRunId: 'shared', observation })),
              },
            ],
          },
        },
      },
      frozen,
      runs,
    ).arguments
    expect(() => validateQualityJourneyTriageReport({ ...report(), ...compiled }, frozen)).not.toThrow()
    return compiled.coverage[0]
  }
  const cite = (criterionIndex: number, reportStepIndex: number, scenarioRevisionId?: string) => ({
    criterionIndex,
    reportStepIndex,
    ...(scenarioRevisionId && { scenarioRevisionId }),
  })

  it('counts the pass when several assertions of one step are cited or the scenario is left out', async () => {
    const both = [4, 5].flatMap(step => [cite(0, step, 'Shipping'), cite(1, step, 'Returns')])
    for (const checks of [both, [cite(0, 5), cite(1, 5)], [cite(0, 3, 'Shipping'), ...both]])
      expect(await review(checks)).toMatchObject({
        outcome: 'PASSED',
        verifiedChecks: [cite(0, 5, 'Shipping'), cite(1, 5, 'Returns')],
      })
  })

  it('still withholds the pass when a criterion has no assertion of its own', async () => {
    for (const checks of [
      [cite(0, 4, 'Shipping'), cite(0, 5, 'Shipping')],
      [cite(0, 5, 'Shipping'), cite(1, 3, 'Returns')],
      [cite(0, 5, 'Shipping'), cite(1, 5, 'Shipping')],
    ])
      expect(await review(checks)).toMatchObject({ outcome: 'NOT_EVALUATED' })
  })
})

it.each([
  ['NOT_EVALUATED', true, 'UNRESOLVED'],
  ['PASSED', true, 'UNRESOLVED'],
  ['NOT_EVALUATED', false, 'FAILED'],
  ['UNRESOLVED', false, 'FAILED'],
] as const)(
  'keeps a review that calls a failed requirement %s (unresolved: %s) and records %s from its own finding',
  async (claimed, unresolved, recorded) => {
    const { compileAppManagedTriageOutput } = await import('./app-managed-triage-contract')
    const { summary, coverage, findings, residualRisks, recommendations } = report()
    findings[0]!.unresolved = unresolved
    coverage[1]!.outcome = claimed
    const { report: compiled } = compileAppManagedTriageOutput(
      {
        toolName: 'quality_journey_triage_submit',
        arguments: { idempotencyKey: 'r', report: { summary, coverage, findings, residualRisks, recommendations } },
      },
      input(),
      [],
    ).arguments
    expect(compiled.coverage[1]!.outcome).toBe(recorded)
    expect(compiled.findings).toEqual(findings)
    expect(() => validateQualityJourneyTriageReport({ ...report(), ...compiled }, input())).not.toThrow()
  },
)
