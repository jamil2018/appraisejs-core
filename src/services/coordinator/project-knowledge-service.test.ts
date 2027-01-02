import { groundedAssessment, investigationHash } from './investigation-result'
import { evidenceState } from '@/lib/quality-journey/understanding-evidence'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey/execution-contracts'
import { evidenceRuns, type RunSource } from './knowledge-run-evidence'
import type { PrismaClient, TestRun } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'

import { qualityJourneyContractVersion } from '@/lib/quality-journey/contracts'
import { getProjectKnowledgeRequirements, investigationFacts, listProjectKnowledge } from './project-knowledge-service'

it('projects independently cited investigation facts in their source feature', () => {
  const facts = investigationFacts([
    {
      kind: 'behavior',
      statement: 'A visitor can find a record.',
      runs: [
        {
          id: 'run',
          completedAt: new Date(),
          state: 'inconclusive',
          investigation: {
            journeyId: 'journey',
            reportId: 'report',
            scenarioId: 'scenario',
            attemptId: 'attempt',
            verdict: 'TARGET_DEFECT',
            summary: 'A query failed.',
            behaviors: [
              {
                label: 'Single word',
                statement: 'A single word finds the record.',
                subfeature: 'Matching',
                citations: [2],
                confidence: 'HIGH',
                route: '/search',
              },
              {
                label: 'Full title',
                statement: 'The full title returns an empty list.',
                subfeature: 'Matching',
                citations: [3],
                confidence: 'HIGH',
                route: '/search',
              },
            ],
          },
        },
      ],
      sources: [
        {
          id: 'revision',
          journeyId: 'journey',
          revision: 2,
          anchor: 'requirement-find',
          features: [{ path: ['Search', 'Results'], relationships: [] }],
        },
      ],
    },
  ])
  expect(facts.map(fact => fact.statement)).toEqual([
    'A single word finds the record.',
    'The full title returns an empty list.',
  ])
  expect(facts.map(fact => fact.sources[0].features?.[0].path)).toEqual([
    ['Search', 'Results', 'Matching'],
    ['Search', 'Results', 'Matching'],
  ])
  expect(facts[0].sources[0].investigation).toMatchObject({ scenarioId: 'scenario', citations: [2] })
  expect(facts.every(fact => fact.runs.length === 0)).toBe(true)
})

it('ranks a reproduced defect above an inconclusive sibling and keeps every current investigation', () => {
  const run: RunSource = {
    id: 'group',
    completedAt: new Date(1),
    coverageCompletedAt: new Date(2),
    coverageReportId: 'current',
    state: 'inconclusive',
    scenarioIds: ['first'],
  }
  function investigated(scenarioId: string, verdict: string, reportId = 'current'): RunSource {
    return {
      ...run,
      scenarioIds: [scenarioId],
      coverageReportId: reportId,
      investigation: {
        journeyId: 'journey',
        reportId,
        scenarioId,
        attemptId: 'attempt-' + scenarioId,
        verdict,
        summary: 'Checked search',
        behaviors: [
          {
            label: 'Search',
            statement: 'Observed ' + scenarioId,
            subfeature: 'Matching',
            citations: [1],
            confidence: 'HIGH',
          },
        ],
      },
    }
  }
  const second = investigated('second', 'TARGET_DEFECT')
  const third = investigated('third', 'ENVIRONMENT')
  const stale = investigated('stale', 'ENVIRONMENT', 'old')
  const runs = [run, second, third, third, stale]
  expect(evidenceState({ kind: 'behavior', runs })).toBe('defect')
  expect(evidenceState({ kind: 'behavior', runs: [run, third] })).toBe('environment')
  expect(evidenceState({ kind: 'behavior', runs: [run, { ...run, designWarning: true }] })).toBe('regression')
  const facts = investigationFacts([
    {
      kind: 'behavior',
      statement: 'Search',
      runs,
      sources: [
        {
          id: 'revision',
          journeyId: 'journey',
          revision: 1,
          anchor: 'requirement-search',
          features: [{ path: ['Search'], relationships: [] }],
        },
      ],
    },
  ])
  expect(facts.map(fact => fact.sources[0].investigation?.scenarioId)).toEqual(['second', 'third'])
  expect(facts.map(fact => fact.statement)).toEqual(['Observed second', 'Observed third'])
})

const charter = {
  schemaVersion: qualityJourneyContractVersion,
  charterId: 'charter-1',
  analysisRevisionId: 'revision-1',
  journeyId: 'journey-1',
  targetProjectId: 'project-1',
  cycleId: 'cycle-1',
  requirementRevisionId: 'requirement-revision-1',
  objectives: ['Guest checkout succeeds'],
  scope: { included: ['Guest checkout'], excluded: [] },
  actors: ['Shopper'],
  requirements: [{ requirementId: 'REQ-1', statement: 'Confirmation includes an order number', sourceRefs: ['Brief'] }],
  obligations: [
    {
      obligationId: 'OB-1',
      requirementId: 'REQ-1',
      statement: 'Inspect confirmation',
      acceptanceSignals: ['Order number shown'],
    },
  ],
  constraints: [],
  assumptions: [],
  risks: [],
  acceptanceSignals: ['Purchase completes'],
  retiredRequirementIds: [],
  questions: [],
  resolvedQuestionAnswerIds: [],
}

function client(artifactJson = JSON.stringify(charter), rowId = 'revision-1') {
  const row = {
    id: rowId,
    artifactRevisionId: 'revision-1',
    journeyId: 'journey-1',
    targetProjectId: 'project-1',
    revision: 1,
    createdAt: new Date('2026-11-30T00:00:00.000Z'),
    artifact: { artifactJson },
    publication: { publishedAt: new Date('2026-11-30T00:00:00.000Z') },
    decision: { decision: 'APPROVED' },
    journey: {
      activeRevisionIdsJson: '{"analysis":"revision-1"}',
      activeDiscoveryRevision: null,
      revisions: [{ contentJson: JSON.stringify({ objective: 'Guest checkout' }) }],
    },
  }
  const findFirst = vi.fn(async (args: { where: { targetProjectId: string } }) =>
    args.where.targetProjectId === 'project-1' ? row : null,
  )
  const findMany = vi.fn(async (args: { where: { targetProjectId: string } }) =>
    args.where.targetProjectId === 'project-1' ? [row] : [],
  )
  const count = vi.fn(async (args: { where: { targetProjectId: string } }) =>
    args.where.targetProjectId === 'project-1' ? 1 : 0,
  )
  return {
    prisma: {
      understandingSource: { findMany: async () => [] },
      qualityJourneyAnalysisRevision: { findFirst, findMany, count },
    } as unknown as PrismaClient,
    findFirst,
    findMany,
  }
}

describe('project knowledge requirements', () => {
  it('projects validated requirement structure from a saved Journey revision', async () => {
    const { prisma } = client()
    const detail = await getProjectKnowledgeRequirements(
      { targetProjectId: 'project-1', revisionId: 'revision-1' },
      prisma,
    )
    expect(detail).toMatchObject({
      journeyTitle: 'Guest checkout',
      status: 'Approved',
      charter: { requirements: [{ requirementId: 'REQ-1', statement: 'Confirmation includes an order number' }] },
    })
    const list = await listProjectKnowledge({ targetProjectId: 'project-1' }, prisma)
    expect(list).toMatchObject({
      total: 1,
      entries: [
        { kind: 'behavior', statement: 'Confirmation includes an order number', sources: [{ id: 'revision-1' }] },
      ],
    })
  })

  it('scopes the detail lookup to the selected project', async () => {
    const { prisma, findFirst } = client()
    await expect(
      getProjectKnowledgeRequirements({ targetProjectId: 'project-2', revisionId: 'revision-1' }, prisma),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ targetProjectId: 'project-2' }) }),
    )
  })

  it('accepts a saved row ID distinct from the charter revision ID', async () => {
    const { prisma } = client(JSON.stringify(charter), 'saved-row-1')
    const detail = await getProjectKnowledgeRequirements(
      { targetProjectId: 'project-1', revisionId: 'saved-row-1' },
      prisma,
    )
    expect(detail).toMatchObject({ id: 'saved-row-1', charter: { analysisRevisionId: 'revision-1' } })
  })

  it('keeps incomplete historical revisions accessible without treating them as knowledge', async () => {
    const { prisma } = client('{"objectives":[]}', 'legacy-row-1')
    const list = await listProjectKnowledge({ targetProjectId: 'project-1' }, prisma)
    expect(list.entries).toEqual([])
    const detail = await getProjectKnowledgeRequirements(
      { targetProjectId: 'project-1', revisionId: 'legacy-row-1' },
      prisma,
    )
    expect(detail).toMatchObject({ id: 'legacy-row-1', revision: 1, charter: null })
  })

  it('searches behavior text and merges identical statements only from active approved revisions', async () => {
    const { prisma, findMany } = client()
    const [row] = await findMany({ where: { targetProjectId: 'project-1' } })
    findMany.mockResolvedValue([
      row,
      { ...row, id: 'second' },
      { ...row, id: 'stale', journey: { ...row.journey, activeRevisionIdsJson: '{}' } },
    ])
    const result = await listProjectKnowledge({ targetProjectId: 'project-1', q: 'ORDER NUMBER' }, prisma)
    expect(result.total).toBe(1)
    expect(result.entries[0].sources.map(s => s.id)).toEqual(['revision-1', 'second'])
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ decision: { decision: 'APPROVED' } }) }),
    )
    expect((await listProjectKnowledge({ targetProjectId: 'project-1', q: 'Guest checkout' }, prisma)).total).toBe(0)
  })
})

function closedRun(outcome = 'PASSED', health = 'valid') {
  const scope = { journeyId: 'journey-1', targetProjectId: 'project-1' }
  const source = {
    ...scope,
    cycleId: 'cycle-1',
    executionCycleId: 'execution-1',
    analysis: { revisionId: 'revision-1' },
    runs: [
      {
        testRunId: 'test-1',
        runId: 'run-1',
        scenarioRevisionId: 'scenario-1',
        evidence: { status: 'COMPLETED', result: 'PASSED', evidenceHealth: health, missingArtifacts: [] },
      },
    ],
    scenarios: [{ revisionId: 'scenario-1', intent: { requirementIds: ['REQ-1'] } }],
  }
  const report = {
    schemaVersion: qualityJourneyContractVersion,
    reportRevisionId: 'report-1',
    executionCycleId: 'execution-1',
    cycleId: 'cycle-1',
    inputHash: hash(source),
    summary: 'Checkout',
    findings: [],
    coverage: [
      {
        requirementId: 'REQ-1',
        scenarioRevisionIds: ['scenario-1'],
        testRunIds: ['test-1'],
        outcome,
        rationale: 'Order number displayed',
      },
    ],
    residualRisks: [],
    recommendations: ['Repeat on release'],
  }
  const contentHash = hash({ report, source })
  const testRun: Pick<
    TestRun,
    'id' | 'runId' | 'targetProjectId' | 'completedAt' | 'status' | 'result' | 'intent' | 'evidenceHealth'
  > = {
    id: 'test-1',
    runId: 'run-1',
    targetProjectId: 'project-1',
    completedAt: new Date(),
    status: 'COMPLETED',
    result: 'PASSED',
    intent: 'QUALITY_JOURNEY',
    evidenceHealth: 'valid',
  }
  return {
    ...scope,
    artifactRevisionId: 'revision-1',
    journey: {
      activeCycleId: 'cycle-1',
      activeTriageReportId: 'report-1',
      designer: null,
      activeScenarioPortfolioRevision: null,
      triageReports: [
        {
          id: 'report-1',
          journeyId: 'journey-1',
          reportJson: JSON.stringify(report),
          contentHash,
          investigations: [],
          investigation: null,
          closure: { journeyId: 'journey-1', reportHash: contentHash },
          assignment: {
            inputJson: JSON.stringify(source),
            executionCycle: {
              ...scope,
              id: 'execution-1',
              cycleId: 'cycle-1',
              predecessorExecutionCycleId: null,
              successorRerunProposals: [],
              testRuns: [{ runId: 'run-1', testRun }],
            },
          },
        },
      ],
    },
  }
}

it('retains passed checks without claiming verification when triage cannot evaluate coverage', () => {
  expect(evidenceRuns(closedRun('NOT_EVALUATED')).get('REQ-1')).toMatchObject([
    { id: 'test-1', state: 'unconfirmed', scenarioIds: ['scenario-1'] },
  ])
  expect(evidenceRuns(closedRun('NOT_EVALUATED', 'invalid_missing_report')).size).toBe(0)
})

it('links only the passing run named by the closed report for the approved requirement', () => {
  const row = closedRun()
  expect(evidenceRuns(row).get('REQ-1')).toMatchObject([{ id: 'test-1' }])
  expect(evidenceRuns(closedRun('UNRESOLVED')).size).toBe(0)
  expect(evidenceRuns(closedRun('PASSED', 'invalid')).size).toBe(0)
  expect(evidenceRuns({ ...row, targetProjectId: 'other' }).size).toBe(0)
  expect(evidenceRuns({ ...row, artifactRevisionId: 'new' }).size).toBe(0)
  const report = row.journey.triageReports[0]
  const run = report.assignment.executionCycle.testRuns[0].testRun
  run.result = 'FAILED'
  expect(evidenceRuns(row).size).toBe(0)
  run.result = 'PASSED'
  report.assignment.inputJson = '{}'
  expect(evidenceRuns(row).size).toBe(0)
})

function siblingChecks(kind: string, state: string, shared = false, separate = false) {
  const row = closedRun()
  const active = row.journey.triageReports[0]
  const source = JSON.parse(active.assignment.inputJson)
  const report = JSON.parse(active.reportJson)
  active.assignment.executionCycle.testRuns[0].testRun.result = 'FAILED'
  source.runs[0].evidence.runResult = 'FAILED'
  source.runs.push({
    ...source.runs[0],
    scenarioRevisionId: 'other',
    evidenceReceiptId: 'receipt',
    evidence: { ...source.runs[0].evidence, result: 'FAILED' },
  })
  source.scenarios.push({ revisionId: 'other', contentHash: 'approved', intent: { requirementIds: ['REQ-2'] } })
  report.coverage.push({
    ...report.coverage[0],
    scenarioRevisionIds: ['other'],
    requirementId: 'REQ-2',
    outcome: state !== 'regression' ? 'UNRESOLVED' : 'FAILED',
  })
  report.findings.push({
    kind,
    scenarioRevisionId: 'other',
    requirementIds: ['REQ-2'],
    findingId: 'finding',
    testRunId: 'test-1',
    evidenceReceiptId: 'receipt',
    targetOutcome: state !== 'regression' ? 'NOT_EVALUATED' : 'FAILED',
    confidence: 'HIGH',
    unresolved: state !== 'regression',
    rationale: 'Missing post',
    competingHypotheses: [],
    postmortem: { observation: 'Missing', expectedBehavior: 'Visible', causalAnalysis: 'Check', nextAction: 'Review' },
  })
  if (shared) {
    source.scenarios[1].intent.requirementIds = report.findings[0].requirementIds = ['REQ-1']
    report.coverage[0].scenarioRevisionIds.push('other')
    report.coverage[0].outcome = report.coverage.pop().outcome
  }
  if (separate) {
    const cycle = active.assignment.executionCycle
    const testRun = { ...cycle.testRuns[0].testRun, id: 'test-2', runId: 'run-2', completedAt: new Date(0) }
    cycle.testRuns.push({ runId: testRun.runId, testRun })
    cycle.testRuns[0].testRun.result = source.runs[0].evidence.runResult = 'PASSED'
    source.runs[1].testRunId = report.findings[0].testRunId = testRun.id
    source.runs[1].runId = testRun.runId
    report.coverage[0].testRunIds.push(testRun.id)
  }
  if (state === 'verified') {
    active.assignment.executionCycle.testRuns[0].testRun.result = source.runs[0].evidence.runResult = 'PASSED'
    source.runs[1].evidence.result = source.runs[1].evidence.runResult = 'PASSED'
    report.findings = []
    report.coverage[0].outcome = 'PASSED'
  }
  report.inputHash = hash(source)
  active.reportJson = JSON.stringify(report)
  active.assignment.inputJson = JSON.stringify(source)
  active.contentHash = hash({ report, source })
  return row
}

it.each([
  ['TARGET_DEFECT', 'regression'],
  ['AUTOMATION_BLOCKED', 'blocked'],
  ['INCONCLUSIVE', 'inconclusive'],
])('keeps the passing citation alongside %s for one requirement, even if the pass finishes last', (kind, state) => {
  for (const separate of [false, true]) {
    const row = siblingChecks(kind, state, true, separate)
    const active = row.journey.triageReports[0]
    active.closure.reportHash = active.contentHash
    const runs = evidenceRuns(row).get('REQ-1')!
    expect(runs).toMatchObject([
      { id: 'test-1', scenarioIds: ['scenario-1'], state: 'unconfirmed' },
      { id: separate ? 'test-2' : 'test-1', scenarioIds: ['other'], state },
    ])
    expect(evidenceState({ kind: 'behavior', runs })).toBe(state)
    if (separate) expect(runs[1].completedAt).toEqual(new Date(0))
  }
})

it('verifies both citations when all scenarios for the requirement passed', () => {
  const row = siblingChecks('', 'verified', true)
  const active = row.journey.triageReports[0]
  active.closure.reportHash = active.contentHash
  expect(evidenceRuns(row).get('REQ-1')).toMatchObject([
    { scenarioIds: ['scenario-1'], state: 'verified' },
    { scenarioIds: ['other'], state: 'verified' },
  ])
})

it.each([
  ['TARGET_DEFECT', 'regression'],
  ['AUTOMATION_BLOCKED', 'blocked'],
  ['INCONCLUSIVE', 'inconclusive'],
])('separates %s from a sibling pass in a failed group', (kind, state) => {
  const row = siblingChecks(kind, state)
  const active = row.journey.triageReports[0]
  expect(evidenceRuns(row).size).toBe(0)
  const pin = {
    kind: 'verified-design/v1',
    verificationId: 'v',
    claimRevisionId: 'claim',
    observationId: 'obs',
    mappingHash: hash('mapping'),
    evidenceHash: hash('observation'),
    operations: [['search']],
  }
  const check = { id: 'v', claimRevisionId: 'claim', discoveryRevisionId: 'discovery', evidenceHash: pin.evidenceHash }
  const scope = {
    ...row,
    journey: {
      ...row.journey,
      triageReports: [{ ...active, closure: null }],
      designer: { checks: [check] },
      activeScenarioPortfolioRevision: {
        journeyId: row.journeyId,
        targetProjectId: row.targetProjectId,
        discoveryRevisionId: 'discovery',
        scenarios: [
          {
            scenarioRevisionId: 'other',
            contentHash: 'approved',
            enrichmentJson: JSON.stringify({ feasibilityNotes: [JSON.stringify(pin)] }),
          },
        ],
      },
    },
  }
  const results = evidenceRuns(scope)
  expect(!!results.get('REQ-2')?.[0].designWarning).toBe(kind === 'INCONCLUSIVE')
  if (kind === 'INCONCLUSIVE') {
    const result = groundedAssessment({
      provider: 'CHATGPT',
      model: 'test',
      investigator: 'Observed',
      triager: 'Reproduced',
      verdict: 'TARGET_DEFECT',
      observations: ['exact', 'word', 'phrase', 'absent', 'suggestion'].map(probe => ({
        probe,
        outcome: ['word', 'suggestion'].includes(probe) ? 'found' : 'empty',
      })),
    })
    const binding = {
      reportId: active.id,
      reportHash: active.contentHash,
      scenarioId: 'other',
      journeyId: row.journeyId,
      targetProjectId: row.targetProjectId,
      attemptId: 'investigate',
    }
    const investigation = {
      ...binding,
      startedAt: new Date(),
      completedAt: new Date(),
      attempts: 1,
      status: 'complete',
      phase: 'complete',
      resultJson: JSON.stringify(result),
      resultHash: investigationHash(binding, result),
    }
    const withInvestigation = () =>
      evidenceRuns({
        ...scope,
        journey: { ...scope.journey, triageReports: [{ ...scope.journey.triageReports[0], investigation }] },
      })
    expect(withInvestigation().get('REQ-1')?.[0].investigation).toBeUndefined()
    expect(withInvestigation().get('REQ-2')?.[0].state).toBe('inconclusive')
    expect(evidenceState({ kind: 'behavior', runs: withInvestigation().get('REQ-2')! })).toBe('defect')
    investigation.resultJson = JSON.stringify({ ...result, triager: 'Edited' })
    expect(withInvestigation().get('REQ-2')?.[0].investigation).toBeUndefined()
  }
  check.evidenceHash = hash('other')
  expect(evidenceRuns(scope).get('REQ-2')?.[0].designWarning).toBeUndefined()
  expect(results.get('REQ-1')).toMatchObject([{ state: 'verified', scenarioIds: ['scenario-1'] }])
  expect(results.get('REQ-2')).toMatchObject([{ state, scenarioIds: ['other'] }])
})

it('keeps only the hash-bound predecessor across rerun cycles', () => {
  const row = closedRun()
  const old = row.journey.triageReports[0]
  const latest = structuredClone(old)
  const source = JSON.parse(latest.assignment.inputJson)
  const report = JSON.parse(latest.reportJson)
  const cycle = latest.assignment.executionCycle
  source.cycleId = report.cycleId = cycle.cycleId = row.journey.activeCycleId = 'cycle-2'
  source.executionCycleId = report.executionCycleId = cycle.id = 'execution-2'
  report.reportRevisionId = latest.id = row.journey.activeTriageReportId = 'report-2'
  source.runs[0].testRunId = report.coverage[0].testRunIds[0] = cycle.testRuns[0].testRun.id = 'test-2'
  source.runs[0].runId = cycle.testRuns[0].runId = cycle.testRuns[0].testRun.runId = 'run-2'
  report.inputHash = hash(source)
  latest.assignment.inputJson = JSON.stringify(source)
  latest.reportJson = JSON.stringify(report)
  latest.closure.reportHash = latest.contentHash = hash({ report, source })
  const proposal = {
    journeyId: row.journeyId,
    targetProjectId: row.targetProjectId,
    sourceExecutionCycleId: 'execution-1',
    reportRevisionId: old.id,
    reportHash: old.contentHash,
  }
  const current = {
    ...latest,
    assignment: {
      ...latest.assignment,
      executionCycle: { ...cycle, predecessorExecutionCycleId: 'execution-1', successorRerunProposals: [proposal] },
    },
  }
  const scope = { ...row, journey: { ...row.journey, triageReports: [current, old] } }
  expect(
    evidenceRuns(scope)
      .get('REQ-1')
      ?.map(r => r.id),
  ).toEqual(['test-2', 'test-1'])
  proposal.reportHash = 'invalid'
  expect(
    evidenceRuns(scope)
      .get('REQ-1')
      ?.map(r => r.id),
  ).toEqual(['test-2'])
})
