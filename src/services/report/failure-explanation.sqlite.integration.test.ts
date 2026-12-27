import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'

import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import {
  describeObservedFailure,
  readReportFailureExplanation,
  saveReportFailureExplanation,
  verifiedReportTriage,
} from './failure-explanation'
import { readReportJourneyAssertion } from './journey-assertion-lineage'

vi.mock('./journey-assertion-lineage', () => ({ readReportJourneyAssertion: vi.fn() }))

const scope = { targetProjectId: 'checkout', reportId: 'report-r1', reportStepId: 'failed-step' }
const assertion = {
  scenarioTitle: 'Guest checkout',
  scenarioRevisionId: 'scenario-r1',
  portfolioRevision: 1,
  approvalId: 'approval-r1',
  approvedAt: new Date('2026-01-01'),
  attemptId: 'attempt-r1',
  evidenceReceiptId: 'receipt-r1',
  receiptHash: hash('receipt'),
  reportHash: hash('sealed report bytes'),
  testRunId: 'run-r1',
  journeyId: 'journey-r1',
  executionCycleId: 'execution-r1',
  definition: { id: 'browser.assertions.text', version: '1' },
  observedError: 'OperationExecutionError: Target text did not contain "Order number:".\nstack-private-detail',
  step: {
    stepId: 'approved-step',
    action: 'Read confirmation',
    expected: 'The confirmation should contain "Order number:".',
  },
}

const pageTitleAssertion = {
  ...assertion,
  definition: { id: 'browser.browser.assertion.assert.page.title', version: '1' },
  step: { ...assertion.step, expected: 'Order number: LOCAL-123' },
  observedError:
    "OperationExecutionError: expected 'Order confirmed' to equal 'Order number: LOCAL-123'\n    at runner (private-path)",
}

it('quotes only the sealed title mismatch for the verified page-title definition and exact approval', () => {
  expect(describeObservedFailure(pageTitleAssertion)).toEqual({
    observed: 'The page title was “Order confirmed” when the assertion ran.',
    nextStep: expect.stringContaining('page title at this step'),
  })
  for (const unverified of [
    { ...pageTitleAssertion, definition: assertion.definition },
    { ...pageTitleAssertion, step: { ...pageTitleAssertion.step, expected: 'A different title' } },
    { ...pageTitleAssertion, observedError: 'Unexpected exception\n' + pageTitleAssertion.observedError },
  ]) {
    expect(describeObservedFailure(unverified).observed).toBe('The runner recorded this approved step as failed.')
  }
})

it('names the approved text a verified run missed and the closest text, only for the exact approval', () => {
  const missed = {
    ...assertion,
    definition: { id: 'browser.synchronization.wait.for.element.state', version: '1' },
    observedError: 'Error: The exact text "Total: $45" was not on the page. The closest text was "Total: $40".\n  at x',
    step: { ...assertion.step, expected: 'Total: $45' },
  }
  expect(describeObservedFailure(missed)).toEqual({
    observed: 'The page did not show “Total: $45” when the assertion ran. The closest text was “Total: $40”.',
    nextStep: expect.stringContaining('Repeat the step'),
  })
  const other = { ...missed, step: { ...missed.step, expected: 'Total: $50' } }
  expect(describeObservedFailure(other).observed).toBe('The runner recorded this approved step as failed.')
})

it('uses the authenticated native page-title result with the exact approved expectation', () => {
  const result = {
    ...pageTitleAssertion,
    observedError: 'Expected: Order number: LOCAL-123\nObserved: Order confirmed',
  }
  const nativeObservation = { expected: 'Order number: LOCAL-123', observed: 'Order confirmed' }
  expect(describeObservedFailure({ ...result, nativeObservation }).observed).toContain('“Order confirmed”')
  expect(describeObservedFailure(result).observed).not.toContain('Order confirmed')
  expect(
    describeObservedFailure({ ...result, nativeObservation, step: { ...result.step, expected: 'Later expectation' } })
      .observed,
  ).not.toContain('Order confirmed')
})

it.each(['token=private-token', 'Password: private-token', 'https://user:private-token@localhost/', 'A'.repeat(200)])(
  'avoids quoting credential-bearing, structured or oversized titles',
  actual => {
    const result = describeObservedFailure({
      ...pageTitleAssertion,
      observedError: pageTitleAssertion.observedError.replace('Order confirmed', actual),
    })
    expect(result.observed).not.toContain(actual)
    expect(result.observed).not.toContain('private-token')
    expect(result.observed).not.toContain('private-path')
  },
)

async function seedReport(client: PrismaClient, directory: string) {
  await createTargetProjectFixture(client, {
    id: scope.targetProjectId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: directory,
    canonicalPath: directory,
    displayName: 'Disposable checkout',
    fingerprint: 'checkout-test',
  })
  const environment = await client.environment.create({
    data: { name: 'Loopback', baseUrl: 'http://127.0.0.1', targetProjectId: scope.targetProjectId },
  })
  await client.testRun.create({
    data: {
      id: assertion.testRunId,
      name: 'Checkout',
      environmentId: environment.id,
      targetProjectId: scope.targetProjectId,
      reports: {
        create: {
          id: scope.reportId,
          name: 'Original report',
          targetProjectId: scope.targetProjectId,
          features: {
            create: {
              name: 'Confirmation',
              uri: 'checkout.feature',
              line: 1,
              keyword: 'Feature',
              scenarios: {
                create: {
                  name: assertion.scenarioTitle,
                  line: 2,
                  keyword: 'Scenario',
                  type: 'scenario',
                  cucumberId: 'checkout',
                  steps: {
                    create: {
                      id: scope.reportStepId,
                      keyword: 'THEN',
                      name: 'Check order number',
                      status: 'FAILED',
                      duration: '10',
                      order: 0,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  })
}

it('retains one independent explanation, withholds unverifiable citations, and restores the original after evidence recovery', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-explanation-'))
  const database = path.join(directory, 'evidence.db')
  await copyMigratedTestDatabase(database)
  const opts = { datasources: { db: { url: `file:${database}` } } }
  const client = new PrismaClient(opts)
  const otherClient = new PrismaClient(opts)
  const load = vi.mocked(readReportJourneyAssertion)
  try {
    await seedReport(client, directory)
    const initial = await client.reportStep.findUniqueOrThrow({ where: { id: scope.reportStepId } })
    load.mockResolvedValue(assertion)
    const available = await readReportFailureExplanation(scope, client)
    expect(available.status).toBe('available')
    expect(await client.reportFailureExplanation.count()).toBe(0)
    const request = { ...scope, expectedEvidenceKey: available.evidenceKey! }
    const [saved, retry] = await Promise.all([
      saveReportFailureExplanation(request, client),
      saveReportFailureExplanation(request, otherClient),
    ])
    expect(retry).toEqual(saved)
    expect(saved).toMatchObject({
      status: 'saved',
      annotationId: expect.any(String),
      explanation: {
        expected: assertion.step.expected,
        observed: 'The target text did not contain “Order number:” when the assertion ran.',
        nextStep: expect.stringContaining('locator'),
        uncertainty: expect.stringContaining('cause'),
        sources: {
          reportId: scope.reportId,
          reportStepId: scope.reportStepId,
          reportHash: assertion.reportHash,
          attemptId: assertion.attemptId,
          scenarioRevisionId: assertion.scenarioRevisionId,
          evidenceReceiptId: assertion.evidenceReceiptId,
        },
      },
    })
    expect((await client.reportFailureExplanation.findFirstOrThrow()).explanationJson).not.toContain(
      'stack-private-detail',
    )
    expect(await client.reportStep.findUnique({ where: { id: scope.reportStepId } })).toEqual(initial)
    expect(await client.reportFailureExplanation.count()).toBe(1)
    expect(await readReportFailureExplanation(scope, client)).toEqual(saved)
    load.mockResolvedValue(null)
    expect(await readReportFailureExplanation(scope, client)).toMatchObject({
      status: 'stale',
      explanation: null,
      evidenceKey: null,
      annotationId: saved.annotationId,
    })
    expect(
      await readReportFailureExplanation({ ...scope, targetProjectId: 'different-project' }, client),
    ).toMatchObject({ status: 'unverified', annotationId: null })
    await expect(saveReportFailureExplanation(request, client)).rejects.toMatchObject({ code: 'CONFLICT' })
    load.mockResolvedValue({ ...assertion, reportHash: hash('different bytes'), attemptId: 'different-attempt' })
    await expect(saveReportFailureExplanation(request, client)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await readReportFailureExplanation(scope, client)).toMatchObject({
      status: 'stale',
      explanation: null,
      evidenceKey: expect.any(String),
    })
    load.mockResolvedValue(assertion)
    expect(await readReportFailureExplanation(scope, otherClient)).toEqual(saved)
    expect(await client.reportFailureExplanation.count()).toBe(1)
  } finally {
    await Promise.all([client.$disconnect(), otherClient.$disconnect()])
    await rm(directory, { recursive: true, force: true })
  }
})

it('only cites a published triage finding from the exact sealed run, scenario, attempt receipt and report revision', () => {
  const run = {
    testRunId: assertion.testRunId,
    scenarioRevisionId: assertion.scenarioRevisionId,
    evidenceReceiptId: assertion.evidenceReceiptId,
    receiptHash: assertion.receiptHash,
  }
  const source = {
    journeyId: assertion.journeyId,
    targetProjectId: scope.targetProjectId,
    executionCycleId: assertion.executionCycleId,
    cycleId: 'cycle-1',
    runs: [run],
  }
  const findings = [
    {
      testRunId: run.testRunId,
      scenarioRevisionId: run.scenarioRevisionId,
      evidenceReceiptId: run.evidenceReceiptId,
      findingId: 'finding-1',
      requirementIds: ['r1'],
      kind: 'INCONCLUSIVE',
      targetOutcome: 'NOT_EVALUATED',
      confidence: 'LOW',
      rationale: 'Text not observed',
      competingHypotheses: ['Different target element'],
      unresolved: true,
      postmortem: {
        observation: 'Missing text',
        expectedBehavior: 'Order visible',
        causalAnalysis: 'Still unknown',
        nextAction: 'Inspect confirmation locator.',
      },
    },
  ]
  const report = {
    schemaVersion: 'appraise.quality-journey/v1',
    reportRevisionId: 'triage-r1',
    executionCycleId: source.executionCycleId,
    cycleId: source.cycleId,
    inputHash: hash(source),
    summary: 'Missing order confirmation',
    findings,
    coverage: [
      {
        requirementId: 'r1',
        scenarioRevisionIds: [run.scenarioRevisionId],
        testRunIds: [run.testRunId],
        outcome: 'UNRESOLVED',
        rationale: 'Investigate',
      },
    ],
    residualRisks: [],
    recommendations: ['Inspect confirmation locator.'],
  }
  const row = {
    id: report.reportRevisionId,
    contentHash: hash({ report, source }),
    reportJson: JSON.stringify(report),
    assignment: { inputHash: hash(source), inputJson: JSON.stringify(source) },
  }
  expect(verifiedReportTriage(row, scope, assertion)?.finding.postmortem.nextAction).toBe(
    'Inspect confirmation locator.',
  )
  expect(verifiedReportTriage(row, scope, { ...assertion, receiptHash: hash('different-attempt') })).toBeNull()
  expect(verifiedReportTriage(row, { ...scope, targetProjectId: 'other' }, assertion)).toBeNull()
  expect(verifiedReportTriage({ ...row, contentHash: hash('other report') }, scope, assertion)).toBeNull()
})
