import { readAdaptive } from './adaptive-assessment'
import { readAssessment } from './investigation-result'
import { readDesignPin } from '@/lib/quality-journey/designer-pin'
import type { EvidenceState } from '@/lib/quality-journey/understanding-evidence'
import type { Prisma } from '@prisma/client'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey/execution-contracts'
import { qualityJourneyTriageReportSchema } from '@/lib/quality-journey/triage-contracts'
import type { TriageInput } from './quality-journey-triage-input'
import { fullyEvidencedPass } from './quality-journey-triage-validation'

const reportSelect = {
  select: {
    id: true,
    journeyId: true,
    contentHash: true,
    reportJson: true,
    investigation: true,
    investigations: { where: { status: 'complete' }, orderBy: { attempts: 'desc' } },
    closure: { select: { reportHash: true, journeyId: true } },
    assignment: {
      select: {
        inputJson: true,
        executionCycle: {
          select: {
            id: true,
            journeyId: true,
            targetProjectId: true,
            cycleId: true,
            predecessorExecutionCycleId: true,
            successorRerunProposals: {
              where: { status: 'STARTED' },
              select: {
                sourceExecutionCycleId: true,
                reportRevisionId: true,
                reportHash: true,
                journeyId: true,
                targetProjectId: true,
              },
            },
            testRuns: {
              select: {
                runId: true,
                testRun: {
                  select: {
                    id: true,
                    runId: true,
                    targetProjectId: true,
                    completedAt: true,
                    result: true,
                    status: true,
                    evidenceHealth: true,
                    intent: true,
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} as const
export const knowledgeRunSelect = {
  activeCycleId: true,
  activeTriageReportId: true,
  designer: {
    select: {
      checks: {
        where: { status: 'ACTION_OBSERVED', reason: 'SIGNAL_NOT_FOUND' },
        select: { id: true, claimRevisionId: true, evidenceHash: true, discoveryRevisionId: true },
      },
    },
  },
  activeScenarioPortfolioRevision: {
    select: {
      journeyId: true,
      targetProjectId: true,
      discoveryRevisionId: true,
      scenarios: { select: { scenarioRevisionId: true, contentHash: true, enrichmentJson: true } },
    },
  },
  triageReports: reportSelect,
} satisfies Prisma.QualityJourneySelect

export type RunSource = {
  id: string
  completedAt: Date
  scenarioIds?: string[]
  state?: EvidenceState
  designWarning?: boolean
  investigation?: {
    scenarioId?: string
    journeyId: string
    reportId: string
    attemptId?: string
    verdict: string
    summary: string
    behaviors?: Array<{
      label: string
      statement: string
      citations: number[]
      confidence: 'HIGH' | 'MEDIUM'
      subfeature: string
      route?: string
    }>
  }
}
type Scope = {
  journeyId: string
  targetProjectId: string
  artifactRevisionId: string
  journey: Prisma.QualityJourneyGetPayload<{ select: typeof knowledgeRunSelect }>
}

// A design warning can coexist with inconclusive triage. Only the exact
// observation pinned by the approved scenario can supply that warning.
function missingDesignSignal(row: Scope, scenario: TriageInput['scenarios'][number]) {
  const portfolio = row.journey.activeScenarioPortfolioRevision
  if (!portfolio || portfolio.journeyId !== row.journeyId || portfolio.targetProjectId !== row.targetProjectId)
    return false
  const approved = portfolio.scenarios.find(
    s => s.scenarioRevisionId === scenario.revisionId && s.contentHash === scenario.contentHash,
  )
  const pin = approved && readDesignPin(approved.enrichmentJson)
  return (
    !!pin &&
    !!row.journey.designer?.checks.some(
      check =>
        check.discoveryRevisionId === portfolio.discoveryRevisionId &&
        check.id === pin.verificationId &&
        check.claimRevisionId === pin.claimRevisionId &&
        check.evidenceHash === pin.evidenceHash,
    )
  )
}

export function evidenceRuns(row: Scope, excludeInvestigationReportId?: string) {
  const history = new Map<string, RunSource[]>()
  if (!row.journey.activeTriageReportId) return history
  const reports = new Map(row.journey.triageReports.map(r => [r.id, r]))
  let id: string | null = row.journey.activeTriageReportId
  while (id) {
    const active = reports.get(id)
    if (
      !active ||
      active.journeyId !== row.journeyId ||
      (active.closure &&
        (active.closure.reportHash !== active.contentHash || active.closure.journeyId !== row.journeyId))
    )
      break
    reports.delete(id)
    const evidence = new Map<string, RunSource[]>()
    try {
      const report = qualityJourneyTriageReportSchema.parse(JSON.parse(active.reportJson))
      const source: TriageInput = JSON.parse(active.assignment.inputJson)
      const cycle = active.assignment.executionCycle
      if (
        report.reportRevisionId !== active.id ||
        (id === row.journey.activeTriageReportId && report.cycleId !== row.journey.activeCycleId) ||
        report.cycleId !== cycle.cycleId ||
        source.cycleId !== report.cycleId ||
        source.journeyId !== row.journeyId ||
        source.targetProjectId !== row.targetProjectId ||
        source.analysis.revisionId !== row.artifactRevisionId ||
        source.executionCycleId !== report.executionCycleId ||
        cycle.id !== report.executionCycleId ||
        cycle.targetProjectId !== row.targetProjectId ||
        cycle.journeyId !== row.journeyId ||
        hash(source) !== report.inputHash ||
        hash({ report, source }) !== active.contentHash
      )
        break
      const runs = new Map(cycle.testRuns.map(binding => [binding.testRun.id, binding]))
      for (const coverage of report.coverage) {
        if (!coverage.testRunIds.length) continue
        const linked = coverage.testRunIds.flatMap(id => {
          const binding = runs.get(id)
          if (!binding) return []
          const run = binding.testRun
          if (
            !run.completedAt ||
            run.targetProjectId !== row.targetProjectId ||
            run.runId !== binding.runId ||
            run.intent !== 'QUALITY_JOURNEY' ||
            !['PASSED', 'FAILED'].includes(run.result ?? '') ||
            run.status !== 'COMPLETED' ||
            run.evidenceHealth !== 'valid'
          )
            return []
          const matched = source.runs.filter(
            item =>
              item.testRunId === id &&
              item.runId === run.runId &&
              (item.evidence.runResult ?? item.evidence.result) === run.result &&
              item.evidence.status === 'COMPLETED' &&
              item.evidence.evidenceHealth === 'valid' &&
              Array.isArray(item.evidence.missingArtifacts) &&
              !item.evidence.missingArtifacts.length &&
              coverage.scenarioRevisionIds.includes(item.scenarioRevisionId) &&
              source.scenarios.some(
                s =>
                  s.revisionId === item.scenarioRevisionId && s.intent.requirementIds?.includes(coverage.requirementId),
              ),
          )
          if (!matched.length) return []
          let designWarning = false
          let state: EvidenceState = 'verified'
          for (const item of matched) {
            if (fullyEvidencedPass(item)) continue
            const finding = report.findings.find(
              f =>
                f.testRunId === id &&
                f.scenarioRevisionId === item.scenarioRevisionId &&
                f.evidenceReceiptId === item.evidenceReceiptId &&
                f.requirementIds.includes(coverage.requirementId),
            )
            if (!finding || coverage.outcome === 'PASSED') return []
            if (finding.kind === 'TARGET_DEFECT' && item.evidence.result === 'FAILED') state = 'regression'
            else if (finding.kind === 'INCONCLUSIVE' && item.evidence.result === 'FAILED') {
              const scenario = source.scenarios.find(s => s.revisionId === item.scenarioRevisionId)
              if (state !== 'regression') state = 'inconclusive'
              if (scenario && missingDesignSignal(row, scenario)) designWarning = true
            } else if (finding.targetOutcome === 'NOT_EVALUATED') {
              if (state === 'verified') state = 'blocked'
            } else return []
          }

          const scenarioIds = matched.map(item => item.scenarioRevisionId)
          const relevantFailures = matched.filter(item => item.evidence.result === 'FAILED')
          const adaptive =
            state === 'inconclusive' && relevantFailures.length === 1 && active.id !== excludeInvestigationReportId
              ? readAdaptive(
                  active.investigations?.find(r => r.scenarioId === relevantFailures[0].scenarioRevisionId),
                  {
                    targetProjectId: row.targetProjectId,
                    journeyId: row.journeyId,
                    reportId: active.id,
                    reportHash: active.contentHash,
                    scenarioId: relevantFailures[0].scenarioRevisionId,
                  },
                )
              : undefined
          const assessment =
            state === 'inconclusive' &&
            active.id !== excludeInvestigationReportId &&
            scenarioIds.length === 1 &&
            readAssessment(active.investigation, {
              targetProjectId: row.targetProjectId,
              journeyId: row.journeyId,
              reportId: active.id,
              reportHash: active.contentHash,
              scenarioId: scenarioIds[0],
            })
          const labels = {
            exact: 'Full title',
            word: 'Single word',
            phrase: 'Two words',
            absent: 'Absent term',
            suggestion: 'Autocomplete',
          }
          const investigation = adaptive
            ? {
                journeyId: row.journeyId,
                reportId: active.id,
                scenarioId: relevantFailures[0].scenarioRevisionId,
                attemptId: active.investigations?.find(r => r.scenarioId === relevantFailures[0].scenarioRevisionId)
                  ?.attemptId,
                verdict: adaptive.verdict,
                summary: adaptive.behaviors?.length
                  ? adaptive.triager
                  : adaptive.learning || 'The investigation did not establish a new behavior.',
                behaviors: adaptive.behaviors?.map(behavior => ({
                  ...behavior,
                  route: adaptive.experiments[behavior.citations.find(index => index > 0)! - 1]?.route,
                })),
              }
            : assessment
              ? {
                  journeyId: row.journeyId,
                  reportId: active.id,
                  verdict: assessment.verdict,
                  summary: assessment.observations.map(o => labels[o.probe] + ' · ' + o.outcome).join('  /  '),
                }
              : undefined
          return [
            {
              id,
              completedAt: run.completedAt,
              scenarioIds,
              ...(investigation && { investigation }),
              ...(designWarning && state === 'inconclusive' && { designWarning }),
              state,
            },
          ]
        })
        if (linked.length !== coverage.testRunIds.length) continue
        // A passing test and an unevaluated requirement are separate facts. Keep the
        // run citation without promoting a partial or redacted check to verified coverage.
        if (
          coverage.outcome === 'NOT_EVALUATED' &&
          linked.every(run => run.state === 'verified') &&
          coverage.scenarioRevisionIds.every(id => linked.some(run => run.scenarioIds.includes(id)))
        ) {
          evidence.set(
            coverage.requirementId,
            linked.map(run => ({ ...run, state: 'unconfirmed' })),
          )
          continue
        }
        // A successful subset cannot override another run that prevented coverage.
        const relevant = coverage.outcome === 'PASSED' ? linked : linked.filter(run => run.state !== 'verified')
        if (relevant.length) evidence.set(coverage.requirementId, relevant)
      }
      for (const [key, values] of evidence) {
        const runs = history.get(key) ?? []
        for (const run of values) if (!runs.some(r => r.id === run.id)) runs.push(run)
        history.set(key, runs)
      }
      // Report edits replace an assessment. Reruns have their own execution
      // cycle and a separate, hash-bound link to the prior reviewed report.
      const proposal = cycle.successorRerunProposals.find(
        p =>
          p.journeyId === row.journeyId &&
          p.targetProjectId === row.targetProjectId &&
          p.sourceExecutionCycleId === cycle.predecessorExecutionCycleId,
      )
      const previous = proposal?.reportRevisionId && reports.get(proposal.reportRevisionId)
      id =
        previous &&
        previous.contentHash === proposal?.reportHash &&
        previous.assignment.executionCycle.id === cycle.predecessorExecutionCycleId
          ? previous.id
          : null
    } catch {
      break
    }
  }
  return history
}
