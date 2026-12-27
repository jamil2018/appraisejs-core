import { Prisma, type PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { sanitizeDiagnosticText } from '@/lib/diagnostic-text'
import type { ReportFailureExplanation, ReportFailureExplanationView } from '@/lib/report-failure-explanation'
import { hashQualityJourneyExecutionValue as hash, qualityJourneyTriageReportSchema } from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'

import { readReportJourneyAssertion } from './journey-assertion-lineage'

type Scope = Parameters<typeof readReportJourneyAssertion>[0]
type Assertion = NonNullable<Awaited<ReturnType<typeof readReportJourneyAssertion>>>
/** The exact sealed execution of one scenario that a review finding must refer to. */
type ReviewedExecution = Pick<
  Assertion,
  'journeyId' | 'executionCycleId' | 'testRunId' | 'scenarioRevisionId' | 'evidenceReceiptId' | 'receiptHash'
>
type PublishedTriage = NonNullable<Awaited<ReturnType<typeof readPublishedTriage>>>
const frozenAssignment = z.object({
  targetProjectId: z.string(),
  journeyId: z.string(),
  executionCycleId: z.string(),
  cycleId: z.string(),
  runs: z.array(
    z.object({
      testRunId: z.string(),
      scenarioRevisionId: z.string(),
      evidenceReceiptId: z.string(),
      receiptHash: z.string(),
    }),
  ),
})

/** Triage is optional. Only the terminal published revision of the exact execution can annotate its runner evidence. */
export async function readPublishedTriage(
  scope: Pick<Scope, 'targetProjectId'>,
  assertion: ReviewedExecution,
  client: PrismaClient,
) {
  const rows = await client.qualityJourneyTriageReport.findMany({
    where: {
      journeyId: assertion.journeyId,
      journey: { targetProjectId: scope.targetProjectId },
      assignment: { executionCycleId: assertion.executionCycleId },
      // A pending revision without a published replacement does not supersede the published report.
      NOT: { successorAssignment: { report: { isNot: null } } },
    },
    select: {
      id: true,
      contentHash: true,
      reportJson: true,
      assignment: { select: { inputJson: true, inputHash: true } },
    },
    take: 2,
  })
  if (rows.length !== 1) return null
  return verifiedReportTriage(rows[0]!, scope, assertion)
}

type TriageRecord = {
  id: string
  contentHash: string
  reportJson: string
  assignment: { inputJson: string; inputHash: string }
}

/** Apply the publisher's hash contract to historical findings, without depending on the active Journey. */
export function verifiedReportTriage(
  row: TriageRecord,
  scope: Pick<Scope, 'targetProjectId'>,
  assertion: ReviewedExecution,
) {
  try {
    const raw: unknown = JSON.parse(row.assignment.inputJson)
    const source = frozenAssignment.parse(raw)
    const report = qualityJourneyTriageReportSchema.parse(JSON.parse(row.reportJson))
    if (
      hash(raw) !== row.assignment.inputHash ||
      hash({ report, source: raw }) !== row.contentHash ||
      report.inputHash !== row.assignment.inputHash ||
      report.reportRevisionId !== row.id ||
      report.executionCycleId !== assertion.executionCycleId ||
      report.cycleId !== source.cycleId ||
      source.executionCycleId !== assertion.executionCycleId ||
      source.targetProjectId !== scope.targetProjectId ||
      source.journeyId !== assertion.journeyId
    )
      return null
    const match = {
      testRunId: assertion.testRunId,
      scenarioRevisionId: assertion.scenarioRevisionId,
      evidenceReceiptId: assertion.evidenceReceiptId,
    }
    const matches = (entry: typeof match) =>
      entry.testRunId === match.testRunId &&
      entry.scenarioRevisionId === match.scenarioRevisionId &&
      entry.evidenceReceiptId === match.evidenceReceiptId
    if (source.runs.filter(run => matches(run) && run.receiptHash === assertion.receiptHash).length !== 1) return null
    const findings = report.findings.filter(matches)
    if (findings.length !== 1) return null
    return { revisionId: row.id, contentHash: row.contentHash, finding: findings[0]! }
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) return null
    throw error
  }
}

/** Recognize runner observations without copying raw application output, stack traces, locators, or page contents. */
export function describeObservedFailure(assertion: Assertion) {
  const diagnostic = assertion.observedError?.split(/\r?\n/, 1)[0] ?? ''
  if (
    assertion.definition.version === '1' &&
    assertion.definition.id === 'browser.browser.assertion.assert.page.title'
  ) {
    const mismatch = /^OperationExecutionError: expected '([^'\\]{0,160})' to equal '([^'\\]{1,200})'$/.exec(diagnostic)
    const observation =
      assertion.nativeObservation ?? (mismatch ? { expected: mismatch[2], observed: mismatch[1] } : undefined)
    if (observation && observation.expected === assertion.step.expected) {
      const actual = sanitizeDiagnosticText(observation.observed)
      // Display plain titles only. Exclude structured data, URLs, controls and token-like values.
      const plainTitle =
        /^[\p{L}\p{M}\p{N} .,!?:()[\]–—_-]*$/u.test(actual) &&
        !/[\p{L}\p{N}_-]{32}/u.test(actual) &&
        !/\b(?:password|secret|token|credential|authorization|bearer)\b/i.test(actual)
      return {
        observed:
          plainTitle && actual
            ? `The page title was “${actual}” when the assertion ran.`
            : 'The page title differed from the approved title when the assertion ran.',
        nextStep: 'Inspect the page title at this step and compare it with the title in the approved assertion.',
      }
    }
  }
  const missingText = /^OperationExecutionError: Target text did not contain "([^"\r\n]{1,200})"\.$/.exec(
    diagnostic,
  )?.[1]
  if (
    assertion.definition.id === 'browser.assertions.text' &&
    assertion.definition.version === '1' &&
    missingText &&
    assertion.step.expected.includes(missingText)
  ) {
    return {
      observed: `The target text did not contain “${missingText}” when the assertion ran.`,
      nextStep:
        'Inspect the reported element at this step and compare its text and locator with the approved assertion.',
    }
  }
  const missed =
    /^(?:Error: )?The exact text "([^"\r\n]{1,80})" was not on the page\.(?: The closest text was "([^"\r\n]{1,80})"\.)?$/.exec(
      diagnostic,
    )
  if (missed && assertion.step.expected.includes(missed[1]!)) {
    return {
      observed:
        `The page did not show “${missed[1]}” when the assertion ran.` +
        (missed[2] ? ` The closest text was “${sanitizeDiagnosticText(missed[2])}”.` : ''),
      nextStep:
        'Repeat the step on the page. If what it shows now is right, update the expected text. If not, it is a bug.',
    }
  }
  return {
    observed: 'The runner recorded this approved step as failed.',
    nextStep: 'Inspect the failed step’s diagnostic and compare the target and timing with the approved assertion.',
  }
}

function compose(scope: Scope, assertion: Assertion, triage: PublishedTriage | null): ReportFailureExplanation {
  const { observed, nextStep } = describeObservedFailure(assertion)
  const hypothesis = triage?.finding.competingHypotheses[0]
  return {
    expected: assertion.step.expected,
    observed,
    nextStep: triage ? sanitizeDiagnosticText(triage.finding.postmortem.nextAction) : nextStep,
    ...(hypothesis ? { hypothesis: sanitizeDiagnosticText(hypothesis) } : {}),
    uncertainty: 'The recorded failure alone does not establish its cause.',
    sources: {
      reportId: scope.reportId,
      reportStepId: scope.reportStepId,
      reportHash: assertion.reportHash,
      testRunId: assertion.testRunId,
      attemptId: assertion.attemptId,
      evidenceReceiptId: assertion.evidenceReceiptId,
      scenarioRevisionId: assertion.scenarioRevisionId,
      approvedStepId: assertion.step.stepId,
      approvalId: assertion.approvalId,
      ...(triage
        ? {
            triageReportRevisionId: triage.revisionId,
            triageReportHash: triage.contentHash,
            findingId: triage.finding.findingId,
          }
        : {}),
    },
  }
}

/** Verified historical facts shared by saved chat replies and report annotations. Read-only. */
export async function readVerifiedReportFailure(scope: Scope, client: PrismaClient = prisma) {
  const assertion = await readReportJourneyAssertion(scope, client)
  if (!assertion) return null
  const triage = await readPublishedTriage(scope, assertion, client)
  const explanation = compose(scope, assertion, triage)
  return { explanation, evidenceKey: hash({ version: 1, project: scope.targetProjectId, explanation }) }
}

export async function readReportFailureExplanation(
  scope: Scope,
  client: PrismaClient = prisma,
): Promise<ReportFailureExplanationView> {
  const current = await readVerifiedReportFailure(scope, client)
  const step = {
    id: scope.reportStepId,
    reportScenario: {
      reportFeature: {
        report: {
          id: scope.reportId,
          targetProjectId: scope.targetProjectId,
          testRun: { targetProjectId: scope.targetProjectId },
        },
      },
    },
  }
  const saved = await client.reportFailureExplanation.findFirst({
    where: { reportStep: step, ...(current ? { evidenceKey: current.evidenceKey } : {}) },
    select: { id: true, explanationJson: true },
  })
  if (current && saved && saved.explanationJson === JSON.stringify(current.explanation))
    return { status: 'saved', ...current, annotationId: saved.id }
  if (saved) return { status: 'stale', evidenceKey: null, explanation: null, annotationId: saved.id }
  const earlier =
    current && (await client.reportFailureExplanation.findFirst({ where: { reportStep: step }, select: { id: true } }))
  return {
    status: earlier ? 'stale' : current ? 'available' : 'unverified',
    evidenceKey: current?.evidenceKey ?? null,
    explanation: null,
    annotationId: earlier?.id ?? null,
  }
}

export async function saveReportFailureExplanation(
  scope: Scope & { expectedEvidenceKey: string },
  client: PrismaClient = prisma,
): Promise<ReportFailureExplanationView> {
  const current = await readVerifiedReportFailure(scope, client)
  if (!current || current.evidenceKey !== scope.expectedEvidenceKey)
    throw new ServiceError(
      'The report evidence changed. Reopen this failed step before explaining it.',
      'CONFLICT',
      409,
    )
  const explanationJson = JSON.stringify(current.explanation)
  const key = { reportStepId: scope.reportStepId, evidenceKey: current.evidenceKey }
  const select = { id: true, explanationJson: true } as const
  let saved
  try {
    saved = await client.reportFailureExplanation.create({ data: { ...key, explanationJson }, select })
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
    saved = await client.reportFailureExplanation.findUnique({ where: { reportStepId_evidenceKey: key }, select })
    if (!saved) throw error
  }
  if (saved.explanationJson !== explanationJson)
    throw new ServiceError('The saved explanation no longer matches its evidence.', 'CONFLICT', 409)
  return { status: 'saved', ...current, annotationId: saved.id }
}
