import { readJourneyTargets } from '@/services/workspace-defaults/journey-targets'
import { environmentFirst } from '@/lib/workspace-defaults/defaults'
import { ProjectCoverage } from '@/components/quality-journey/project-coverage'
import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import { journeyConversationWhere } from '@/services/conversation/journey-conversation-thread-storage'
import { journeyDisplayTitle } from './journey-display-title'
import { readJourneyAccess } from '@/services/coordinator/journey-sign-in'
import { JourneyAccess } from './journey-sign-in'
import { readJourneyDesigner } from '@/services/coordinator/journey-design-service'
import { JourneyDesigner } from './journey-designer'
import { needsCriteriaChange } from '@/lib/quality-journey/designer'
import { TemplateProvenance } from '@/components/quality-journey/template-provenance'
import { getAppManagedAnonymousDiscoveryCaptureStatus } from '@/services/coordinator/app-managed-discovery-capture'
import { getManagedScoutEvidenceReview } from '@/services/coordinator/app-managed-discovery-evidence'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import {
  managedJourneyProvider,
  managedJourneyProviderEnabled,
} from '@/services/coordinator/app-managed-provider-sender'
import { JourneyProviderReadinessRefresh } from './journey-provider-readiness-refresh'
import { InvestigatorPanel } from './investigator-panel'
import { readSelectedRegressions } from '@/services/coordinator/regression-designer'
import { RegressionProposals } from './regression-proposals'
import { ClosurePanel } from './closure-panel'
import { ManagedJourneyOwnershipControl } from './managed-journey-ownership-control'
import { ManagedJourneyProgression } from './managed-journey-progression'
import { ManagedTriageControl } from './managed-triage-control'
import { ManualAutomationControl } from './manual-automation-control'
import { OperatorTriageControl } from './operator-triage-control'
import { getOperatorTriageAvailable } from '@/services/coordinator/app-managed-triage-service'
import {
  getAppManagedAutomatorManualRecovery,
  observePendingManualAutomationRecovery,
  getAppManagedManualAutomationDraftContext,
} from '@/services/coordinator/app-managed-automation-manual-recovery'
import {
  getAppManagedTriageRecovery,
  readRetainedTriageNotes,
} from '@/services/coordinator/app-managed-triage-recovery'
import { getQualityJourneyClosure } from '@/services/coordinator/quality-journey-closure-service'
import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { CircleAlert, ListChecks, ShieldCheck } from 'lucide-react'
import { notFound } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { requireActiveProject } from '@/lib/active-project'
import { coverageSections, scenarioGaps } from '@/lib/quality-journey/scenario-clarification'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { getQualityJourneyAnalysis } from '@/services/coordinator/quality-journey-analysis-service'
import { getQualityJourneyDiscovery } from '@/services/coordinator/quality-journey-discovery-service'
import { getQualityJourneyAnalysisDiscoverySetup } from '@/services/coordinator/quality-journey-managed-discovery-setup'
import {
  getAppManagedPreparationRecovery,
  getAppManagedScenarioDesignCorrection,
} from '@/services/coordinator/app-managed-scenario-automation-recovery'
import { getQualityJourney } from '@/services/coordinator/quality-journey-service'
import { getQualityJourneyScenarioPortfolio } from '@/services/coordinator/quality-journey-scenario-service'
import { getQualityJourneyAutomationContext } from '@/services/coordinator/quality-journey-automation-service'
import { getQualityJourneyExecution } from '@/services/coordinator/quality-journey-execution-service'
import { getQualityJourneyTriage } from '@/services/coordinator/quality-journey-triage-service'
import prisma from '@/config/db-config'
import { JourneyRunCockpit } from './journey-run-cockpit'
import { JourneyActivity, JourneyStageLabel, type ExecutionActivity } from './journey-activity'
import { preparationMessages, executionMessages, browsers, inspectionOnly } from './journey-task-messages'
import { JourneyStageTimeline } from './journey-stage-timeline'
import { projectJourneyStageActivity } from '@/services/coordinator/journey-stage-activity'
import { retryDiscoveryState } from './retry-discovery-state'
import { JourneyExecutionStatus } from './journey-execution-status'
import { JourneyRecoveryPanel } from './journey-recovery-panel'
import { endedRequestHash } from '@/services/coordinator/app-managed-ended-request'
import { ServiceError } from '@/services/shared/errors'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'

import { AnalysisReviewControls } from './analysis-review-controls'
import { AnalysisApprovalReceipt } from './analysis-approval-receipt'
import { AutomationMaterializationStatus } from './automation-materialization-status'
import { readPreparationFailure } from '@/lib/quality-journey/preparation-failure'
import { RequestRetryControl } from './request-retry-control'
import { AnalysisRecoveryControl } from './analysis-recovery-control'
import { getQualityJourneyStatusSnapshot } from '@/services/coordinator/quality-journey-query-service'
import { JourneyStatusObservationProvider } from './journey-status-observation'
import { readReviewPlacement } from '@/services/coordinator/reviewed-placement'
import { ScenarioPortfolioReview } from './scenario-portfolio-review'
import { DiscoveryBrowserPanel } from './discovery-browser-panel'
import { JourneyBrowserPreview } from './journey-browser-preview'
import { JourneyLiveBrowser } from './journey-live-browser'
import { DiscoverySetupPanel } from './discovery-setup-panel'
import { ManagedDiscoveryControl } from './managed-discovery-control'
import { ManagedScenarioAutomationControl } from './managed-scenario-automation-control'
import { TriageReportPanel } from './triage-report-panel'
import { toAnalysisRevisionView } from './quality-journey-view-model'
import { JourneyFocusCard } from './journey-focus-card'
import { currentJourneyAnalysis, currentJourneyFocus } from './journey-focus-data'

import {
  analysisApprovalReceiptText,
  chatAnalysisQuestionSchema,
  chatAnalysisReviewSchema,
} from '@/lib/conversation/analysis-review'
import { chatScenarioReviewSchema } from '@/lib/conversation/scenario-review'
import { latestRerunReview } from '@/lib/conversation/rerun-review'
import { runStopReviewSchema } from '@/lib/conversation/run-stop-review'
import { readJourneyConversation } from '@/services/conversation/journey-conversation-service'
import { readJourneyRunEvidence } from '@/services/conversation/conversation-journey-evidence'
import { withSortedFailures } from '@/services/report/sorted-failures'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { withProjectScope } from '@/lib/project-scope'
import { ChatLiveTurnProvider } from '../../conversations/chat-live-turn'
import { ConversationComposer } from '../../conversations/conversation-composer'
import { ChatChoiceReceipt } from '../../conversations/chat-choice'
import { ConversationMessageItem } from '../../conversations/conversation-message'
import { userMessageClass } from '../../conversations/conversation-message-styles'
import { ConversationViewport } from '../../conversations/conversation-viewport'
import { readJourneyChatFocus } from './journey-chat-focus'
import { PinnedStage } from './stages/pinned-stage'
import { coverageCriteria, coverageGaps } from '@/lib/quality-journey/requirement-coverage'
import { JourneyFinalReport } from './journey-final-report'
import { JourneyResultsReport } from './journey-results-report'
import { openJourneyConversationAction } from './journey-conversation-action'
import { allowsPreparedExport, preparedExportEnvironments } from '@/services/coordinator/prepared-native-export'
import { PreparedScenarioFlow, PreparedScenarioLinks } from './prepared-scenario-flow'
import { readPreparedScenarioData } from './prepared-scenario-data'

type PageProps = {
  params: Promise<{ journeyId: string }>
  searchParams?: Promise<{ project?: string; before?: string; view?: string; investigationScenario?: string }>
}

function LinkedFollowUpAction({
  visible,
  journeyId,
  projectId,
}: {
  visible: boolean
  journeyId: string
  projectId: string
}) {
  if (!visible) return null
  return (
    <Button
      variant="outline"
      nativeButton={false}
      render={
        <Link
          href={`/quality-journeys/new?project=${encodeURIComponent(projectId)}&predecessor=${encodeURIComponent(journeyId)}`}
        />
      }
    >
      Start linked follow-up journey
    </Button>
  )
}

async function loadJourneySupplementalArtifacts(journeyId: string, projectId: string, stage: string) {
  const scenarioStages = [
    'SCENARIO_DESIGN',
    'SCENARIO_REVIEW',
    'AUTOMATION',
    'EXECUTION',
    'TRIAGE',
    'REPORT_REVIEW',
    'CLOSED',
  ]
  const automationStages = ['AUTOMATION', 'EXECUTION', 'TRIAGE', 'REPORT_REVIEW', 'CLOSED']
  const scenarioPortfolio = scenarioStages.includes(stage)
    ? await getQualityJourneyScenarioPortfolio({ journeyId, targetProjectId: projectId }).catch(error => {
        if (error instanceof ServiceError && error.code === 'NOT_FOUND') return null
        throw error
      })
    : null
  const automationContext =
    automationStages.includes(stage) &&
    (stage !== 'AUTOMATION' || Boolean(scenarioPortfolio?.portfolio?.approvedIntentHash))
      ? await getQualityJourneyAutomationContext({ journeyId, targetProjectId: projectId })
      : null
  // These are immutable, reviewable lifecycle records. Keep them available once
  // they exist, even when the current Runner stage has moved past their gate.
  return { scenarios: scenarioPortfolio, automation: automationContext }
}

async function loadDesignStageContext(journeyId: string, projectId: string, stage: string) {
  const [discoverySetup, preparationRecovery, designCorrection] = await Promise.all([
    stage === 'ANALYSIS_REVIEW'
      ? getQualityJourneyAnalysisDiscoverySetup({ journeyId, targetProjectId: projectId })
      : null,
    ['SCENARIO_DESIGN', 'SCENARIO_REVIEW', 'AUTOMATION'].includes(stage)
      ? getAppManagedPreparationRecovery({
          journeyId,
          targetProjectId: projectId,
          role: stage === 'AUTOMATION' ? 'AUTOMATOR' : 'TEST_SCENARIO_DESIGNER',
        })
      : null,
    stage === 'SCENARIO_DESIGN'
      ? getAppManagedScenarioDesignCorrection({ journeyId, targetProjectId: projectId })
      : null,
  ])
  return { discoverySetup, preparationRecovery, designCorrection }
}

async function loadRunStageContext(
  journeyId: string,
  projectId: string,
  stage: string,
  stateHash: string,
  unifiedDesign: boolean,
) {
  const scope = { journeyId, targetProjectId: projectId }
  // These observations use separate interactive SQLite transactions. Start the
  // second only after the first has released its connection.
  const discoveryCaptureStatus =
    !unifiedDesign && stage === 'DISCOVERY'
      ? await getAppManagedAnonymousDiscoveryCaptureStatus({ ...scope, expectedStateHash: stateHash })
      : null
  const managedScoutEvidenceReview =
    !unifiedDesign && stage === 'DISCOVERY' ? await getManagedScoutEvidenceReview(scope) : null
  const [triageRecovery, manualPreparation, operatorTriageAvailable] = await Promise.all([
    ['TRIAGE', 'REPORT_REVIEW'].includes(stage) ? getAppManagedTriageRecovery(scope) : null,
    stage === 'AUTOMATION' ? loadManualPreparation(journeyId, projectId) : null,
    stage === 'TRIAGE' ? getOperatorTriageAvailable(scope) : false,
  ])
  return {
    triageRecovery,
    discoveryCaptureStatus,
    managedScoutEvidenceReview,
    manualPreparation,
    operatorTriageAvailable,
  }
}

async function loadJourneyDetail(
  journeyId: string,
  projectId: string,
  journey: Awaited<ReturnType<typeof getQualityJourney>>,
) {
  // Avoid competing SQLite transactions during the transition to design.
  const scope = { journeyId, targetProjectId: projectId }
  const analysis = await getQualityJourneyAnalysis(scope)
  const designer = await readJourneyDesigner(scope)
  const { revision, view: activeAnalysis } = currentJourneyAnalysis(journey, analysis)
  const answerable =
    journey.journey.stage === 'ANALYSIS_REVIEW' ||
    (journey.journey.stage === 'ANALYSIS' && Boolean(revision && !revision.publication))
  const [
    { scenarios, automation },
    discovery,
    execution,
    triage,
    targets,
    attempts,
    requirement,
    selectedRegressions,
    { discoverySetup, preparationRecovery, designCorrection },
    { triageRecovery, discoveryCaptureStatus, managedScoutEvidenceReview, manualPreparation, operatorTriageAvailable },
  ] = await Promise.all([
    loadJourneySupplementalArtifacts(journeyId, projectId, journey.journey.stage),
    designer ? null : loadActiveDiscovery(journey.journey.stage, journeyId, projectId),
    getQualityJourneyExecution({ journeyId, targetProjectId: projectId }),
    getQualityJourneyTriage({ journeyId, targetProjectId: projectId }),
    readJourneyTargets(projectId, journeyId, journey.journey.activeRevisionIds.journey),
    prisma.qualityJourneyWorkAttempt.findMany({
      where: { workItem: { journeyId, targetProjectId: projectId } },
      select: {
        id: true,
        workItemId: true,
        attempt: true,
        status: true,
        startedAt: true,
        completedAt: true,
        dispatchAdapterId: true,
        failureJson: true,
        managedWorkerPoolDispatch: true,
        dispatchStartedAt: true,
      },
      orderBy: [{ workItemId: 'asc' }, { attempt: 'asc' }],
    }),
    prisma.qualityJourneyRevision.findFirst({
      where: { journeyId },
      orderBy: { revision: 'asc' },
      select: { contentJson: true },
    }),
    ['ANALYSIS', 'ANALYSIS_REVIEW', 'DISCOVERY', 'SCENARIO_DESIGN', 'SCENARIO_REVIEW'].includes(journey.journey.stage)
      ? readSelectedRegressions(prisma, journeyId, projectId)
      : [],
    loadDesignStageContext(journeyId, projectId, journey.journey.stage),
    loadRunStageContext(journeyId, projectId, journey.journey.stage, journey.journey.stateHash, Boolean(designer)),
  ])
  return {
    placement: await readReviewPlacement(
      prisma,
      scenarios?.portfolio,
      projectId,
      journeyId,
      journey.journey.stage,
      journey.journey.hostingMode,
    ),
    designer,
    selectedRegressions,
    activeAnalysis,
    previousAnalyses: analysis.revisions
      .filter(item => revision && item.revision < revision.revision)
      .map(toAnalysisRevisionView),
    answerable,
    journey,
    discovery,
    discoverySetup,
    preparationRecovery,
    designCorrection,
    triageRecovery,
    discoveryCaptureStatus,
    managedScoutEvidenceReview,
    manualPreparation,
    operatorTriageAvailable,
    scenarios,
    automation,
    execution,
    triage,
    environments: targets.rows,
    executionTargets: targets.execution,
    discoveryPreference: targets.discoveryPreference,
    attempts,
    requirementSummary: requirement
      ? qualityJourneyRequirementSummary(requirement.contentJson)
      : 'Requirement snapshot unavailable',
  }
}

async function loadManualPreparation(journeyId: string, targetProjectId: string) {
  const scope = { journeyId, targetProjectId }
  const [recovery, issued] = await Promise.all([
    getAppManagedAutomatorManualRecovery({ ...scope, includeWaiting: true }),
    observePendingManualAutomationRecovery(scope),
  ])
  if (!recovery && !issued) return null
  const context = issued || !recovery?.availableAt ? await getAppManagedManualAutomationDraftContext(scope) : null
  return { recovery, issued, choices: context?.choices }
}

async function loadActiveDiscovery(stage: string, journeyId: string, projectId: string) {
  if (stage !== 'DISCOVERY') return null
  return getQualityJourneyDiscovery({ journeyId, targetProjectId: projectId }).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') return null
    throw error
  })
}

function discoveryBrowserView(
  discovery: Awaited<ReturnType<typeof getQualityJourneyDiscovery>> | null,
  environments: Array<{ id: string; name: string }>,
) {
  if (!discovery?.activeDiscoveryRevisionId) return null
  const active = discovery.revisions.find(revision => revision.id === discovery.activeDiscoveryRevisionId)
  if (!active) return null
  const scope = JSON.parse(active.scoutScopeJson) as {
    environmentIds?: string[]
    routes?: string[]
    environmentBindings?: Array<{ environmentId: string; discoveryAuthTransitPolicyJson: string | null }>
  }
  const environmentIds = new Set(scope.environmentIds ?? [])
  const routes = [...new Set(scope.routes ?? [])].toSorted()
  if (!routes.length) return null
  return {
    id: active.id,
    workItemId: active.scoutWorkItemId,
    environments: environments.filter(environment => environmentIds.has(environment.id)),
    routes,
    authFlows: (scope.environmentBindings ?? []).flatMap(binding => {
      if (!binding.discoveryAuthTransitPolicyJson) return []
      try {
        const value = JSON.parse(binding.discoveryAuthTransitPolicyJson) as { flows?: Array<{ flowId?: string }> }
        return (value.flows ?? [])
          .filter((flow): flow is { flowId: string } => typeof flow.flowId === 'string')
          .map(flow => ({ environmentId: binding.environmentId, flowId: flow.flowId }))
      } catch {
        return []
      }
    }),
  }
}

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const [{ journeyId }, query] = await Promise.all([params, searchParams])
  const { id: targetProjectId } = await requireActiveProject(query?.project)
  const journey = await prisma.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId },
    select: { revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true } } },
  })
  const requirement = journey?.revisions[0]?.contentJson
  if (!requirement) return { title: 'Quality Journey' }
  const thread = await prisma.projectConversation.findFirst({
    where: journeyConversationWhere({ targetProjectId, journeyId }),
    select: { title: true },
  })
  return { title: journeyDisplayTitle(thread?.title ?? qualityJourneyRequirementSummary(requirement)) }
}

function detailPresentation(
  detail: Awaited<ReturnType<typeof loadJourneyDetail>>,
  closure: Awaited<ReturnType<typeof getQualityJourneyClosure>>,
) {
  const portfolio = detail.scenarios ? detail.scenarios.portfolio : null
  const materializations = detail.automation ? detail.automation.materializations : []
  const activeDiscovery = detail.discovery?.revisions.find(
    revision => revision.id === detail.discovery?.activeDiscoveryRevisionId,
  )
  const readyScenarios = new Set(
    materializations.filter(item => item.preparationVerified).map(item => item.scenarioRevisionId),
  )
  const needsRepreparation = materializations.some(item => item.preparedCapsule && !item.preparationVerified)
  const allPrepared = Boolean(
    detail.automation?.scenarioRevisionIds.length &&
    detail.automation.scenarioRevisionIds.every(id => readyScenarios.has(id)),
  )
  const discoveryFailure = (role: string) =>
    detail.attempts.find(
      attempt =>
        attempt.status === 'IN_PROGRESS' &&
        attempt.dispatchAdapterId &&
        attempt.failureJson?.includes('"stage"') &&
        !endedRequestHash(attempt.failureJson) &&
        detail.journey.workItems.some(
          item =>
            item.cycleId === detail.journey.journey.activeCycleId &&
            item.status === 'IN_PROGRESS' &&
            item.role === role &&
            item.id === attempt.workItemId &&
            attempt.attempt === item.currentAttempt,
        ),
    )
  const resourceFailure = discoveryFailure('RESOURCE_EXPLORER')
  return {
    portfolio,
    allPrepared,
    needsRepreparation,
    scoutFailed: Boolean(discoveryFailure('SCOUT')),
    explorerFailed: Boolean(resourceFailure),
    resourceAttemptId: resourceFailure?.failureJson?.match(/"stage":"(?:CONTRACT_PREFLIGHT|OUTPUT_VALIDATION)"/)
      ? resourceFailure.id
      : undefined,
    requestedExecutionConsentCount: detail.execution.consents.filter(consent => consent.status === 'REQUESTED').length,
    hasClosureReceipt: Boolean(closure.receipt),
    discoveryCorrectionReady: activeDiscovery?.status === 'INVALIDATED',
    capsuleIds: materializations.flatMap(item =>
      item.status === 'MATERIALIZED' && item.preparedCapsule ? [item.preparedCapsule.id] : [],
    ),
  }
}

type Detail = Awaited<ReturnType<typeof loadJourneyDetail>>

type CurrentWorkProps = {
  detail: Detail
  presentation: ReturnType<typeof detailPresentation>
  projectId: string
  closure: Awaited<ReturnType<typeof getQualityJourneyClosure>>
  runCard?: ReactNode
  compactReview?: boolean
  hasReport?: boolean
}

function JourneyHistory({ detail, projectId, closed }: { detail: Detail; projectId: string; closed: boolean }) {
  const { journey, activeAnalysis } = detail
  const journeyId = journey.journey.journeyId
  return (
    <details id="history" className="border-t pt-3">
      <summary className="cursor-pointer text-sm font-medium">History</summary>
      <div className="mt-4 space-y-4">
        {[...detail.previousAnalyses, ...(activeAnalysis ? [activeAnalysis] : [])]
          .filter(item => item.publication || item.questions.some(question => question.answers.length))
          .map(item => (
            <details key={item.analysisRevisionId}>
              <summary className="cursor-pointer text-sm">
                {item.publication ? 'Requirements review' : 'Saved answers'} {item.revision}
              </summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {item.publication && item.requirements.map(row => <li key={row.requirementId}>{row.statement}</li>)}
              </ul>
              {item.questions.map(q => (
                <div key={q.id} className="mt-2 text-sm">
                  <p>{q.prompt}</p>
                  {q.answers.map(a => (
                    <p key={a.answerId} className="text-muted-foreground">
                      {a.answer}
                    </p>
                  ))}
                </div>
              ))}
            </details>
          ))}
        <Timeline unifiedDesign={Boolean(detail.designer)} events={journey.events} />
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<Link href={`/quality-journeys/${journeyId}/artifacts?project=${encodeURIComponent(projectId)}`} />}
        >
          Browse files and evidence
        </Button>
        <LinkedFollowUpAction journeyId={journeyId} projectId={projectId} visible={closed} />
      </div>
    </details>
  )
}

function JourneyCurrentWork({
  detail,
  presentation,
  projectId,
  closure,
  runCard,
  hasReport,
  compactReview,
}: CurrentWorkProps) {
  const {
    journey,
    activeAnalysis,
    answerable,
    discovery,
    discoverySetup,
    preparationRecovery,
    designCorrection,
    automation,
    execution,
    triage,
    environments,
  } = detail
  const { stage, journeyId, stateHash } = journey.journey
  const workerProvider = managedJourneyProvider(journey.journey)
  const workerEnabled = managedJourneyProviderEnabled(workerProvider)
  const preparationWork =
    stage === 'AUTOMATION'
      ? journey.workItems.find(item => item.role === 'AUTOMATOR' && journey.journey.activeWorkItemIds.includes(item.id))
      : null
  const preparationAttempt =
    preparationWork &&
    detail.attempts.find(
      attempt =>
        attempt.workItemId === preparationWork.id &&
        attempt.attempt === preparationWork.currentAttempt &&
        attempt.dispatchAdapterId === 'APP_SERVER_LOCAL_V1_PREPARATION_AUTOMATOR',
    )
  const triageWork =
    stage === 'TRIAGE' && !triage.activeReportRevisionId
      ? journey.workItems.find(item => item.role === 'TRIAGER' && journey.journey.activeWorkItemIds.includes(item.id))
      : null
  const failedReport =
    triageWork &&
    detail.attempts.find(
      attempt =>
        attempt.workItemId === triageWork.id &&
        attempt.attempt === triageWork.currentAttempt &&
        attempt.dispatchAdapterId === 'APP_SERVER_LOCAL_V1_TRIAGE',
    )
  const triageAssignment = triageWork && triage.assignments.find(assignment => assignment.workItemId === triageWork.id)
  const retainedNotes =
    failedReport?.failureJson && triageAssignment
      ? readRetainedTriageNotes(failedReport.failureJson, triageAssignment)
      : null
  const scenarioTitles = Object.fromEntries(
    triage?.assignments.flatMap(({ input }) =>
      input.scenarios.flatMap(({ revisionId, intent }) =>
        typeof intent.title === 'string' ? [[revisionId, intent.title]] : [],
      ),
    ) ?? [],
  )
  const run = (
    <section id="execution" tabIndex={-1}>
      {runCard ?? (
        <JourneyExecutionStatus
          execution={execution}
          journeyId={journeyId}
          targetProjectId={projectId}
          stateHash={stateHash}
          stage={stage}
          environments={environments}
          executionTargets={detail.executionTargets}
          capsuleIds={presentation.capsuleIds}
          scenarioTitles={scenarioTitles}
        />
      )}
    </section>
  )
  switch (stage) {
    case 'ANALYSIS':
    case 'ANALYSIS_REVIEW':
      return activeAnalysis &&
        ((stage === 'ANALYSIS_REVIEW' && activeAnalysis.publication) ||
          (answerable && activeAnalysis.questions.length > 0)) ? (
        <section id="analysis" tabIndex={-1} className="space-y-3">
          <AnalysisReviewControls
            compact={compactReview}
            criteriaCheck={detail.designer?.criteriaCheck}
            discoveryReady={discoverySetup?.ready ?? true}
            needsTargetUrl={discoverySetup?.needsTargetUrl}
            suggestedTargetUrl={discoverySetup?.suggestedTargetUrl}
            pages={discoverySetup?.pages}
            targetProjectId={projectId}
            previousAnalyses={detail.previousAnalyses}
            analysis={activeAnalysis}
            answerable={answerable}
            journeyId={journeyId}
            stage={stage}
            stateHash={stateHash}
            analysisReviewHash={journey.journey.analysisReviewHash}
            unresolvedQuestionIds={journey.journey.unresolvedQuestionIds}
          />

          {stage === 'ANALYSIS_REVIEW' &&
          activeAnalysis.publication &&
          discoverySetup &&
          discoverySetup.missing.length > 0 &&
          !journey.journey.unresolvedQuestionIds.length ? (
            <DiscoverySetupPanel prerequisites={discoverySetup} projectId={projectId} />
          ) : null}
        </section>
      ) : null
    case 'DISCOVERY': {
      const browser = discoveryBrowserView(discovery, environmentFirst(environments, detail.discoveryPreference))
      return (
        <section id="discovery" tabIndex={-1}>
          {journey.journey.status === 'ACTIVE' &&
          (detail.designer
            ? presentation.resourceAttemptId && !presentation.discoveryCorrectionReady
            : presentation.scoutFailed || presentation.explorerFailed || presentation.discoveryCorrectionReady) ? (
            <ManagedDiscoveryControl
              key={stateHash}
              unifiedDesign={Boolean(detail.designer)}
              correctionReady={presentation.discoveryCorrectionReady}
              scoutAccepted={Boolean(detail.designer) || !presentation.scoutFailed}
              resourceAccepted={!presentation.explorerFailed}
              resourceAttemptId={presentation.resourceAttemptId}
              journeyId={journeyId}
              stateHash={stateHash}
              enabled={workerEnabled}
              provider={workerProvider}
            />
          ) : null}
          {!detail.designer && browser ? (
            <JourneyBrowserPreview
              key={browser.id}
              journeyId={journeyId}
              projectId={projectId}
              discoveryRevisionId={browser.id}
              inspecting={detail.discoveryCaptureStatus === 'INSPECTING'}
            />
          ) : null}
          {!detail.designer && (
            <DiscoveryBrowserPanel
              journeyId={journeyId}
              discovery={browser}
              automaticStatus={detail.discoveryCaptureStatus ?? undefined}
              managedReview={detail.managedScoutEvidenceReview}
            />
          )}
        </section>
      )
    }
    case 'SCENARIO_DESIGN':
    case 'SCENARIO_REVIEW':
      return (
        <section id="scenarios" tabIndex={-1}>
          {designCorrection || preparationRecovery ? (
            <ManagedScenarioAutomationControl
              key={`designer:${designCorrection?.failureHash ?? preparationRecovery?.candidateHash ?? 'dispatch'}`}
              correction={designCorrection}
              recovery={preparationRecovery}
              journeyId={journeyId}
              stateHash={stateHash}
              enabled={workerEnabled}
              provider={workerProvider}
              role="TEST_SCENARIO_DESIGNER"
            />
          ) : null}
          {stage === 'SCENARIO_REVIEW' &&
            detail.designer &&
            workerEnabled &&
            journey.journey.status === 'ACTIVE' &&
            !execution.cycles.length &&
            detail.scenarios?.portfolio?.scenarios.every(s => !s.decisions.length) && (
              <RegressionProposals
                key={stateHash}
                projectId={projectId}
                journeyId={journeyId}
                expectedStateHash={stateHash}
              />
            )}
          <ScenarioPortfolioReview
            placement={detail.placement}
            coverageScope={
              activeAnalysis?.decision?.decision === 'APPROVED'
                ? {
                    criteria: coverageCriteria(activeAnalysis).map(c => c.outcome),
                    gaps: presentation.portfolio
                      ? coverageGaps({
                          analysis: { content: activeAnalysis },
                          scenarios: presentation.portfolio.scenarios.map(s => ({
                            intent: JSON.parse(s.behavioralIntentJson),
                          })),
                        }).map(g => g.reason)
                      : [],
                    requirements: activeAnalysis.requirements,
                    excluded: activeAnalysis.scope.excluded,
                  }
                : undefined
            }
            journeyId={journeyId}
            autonomy={journey.journey.autonomy}
            design={detail.designer}
            portfolio={presentation.portfolio}
            stage={stage}
            stateHash={stateHash}
          />
        </section>
      )
    case 'AUTOMATION':
      return (
        <>
          {
            <section id="automation" tabIndex={-1} className="space-y-3">
              {/* A ready run card already opens with this status. */}
              {!(runCard && presentation.allPrepared && !automation?.remediation?.verifiedExploreRepair) && (
                <AutomationMaterializationStatus
                  context={automation}
                  failure={readPreparationFailure(preparationAttempt?.failureJson ?? null)}
                  liveFailure
                  projectId={projectId}
                  journeyId={journeyId}
                />
              )}
              {detail.manualPreparation?.recovery || detail.manualPreparation?.issued ? (
                <ManualAutomationControl
                  journeyId={journeyId}
                  stateHash={stateHash}
                  recovery={detail.manualPreparation.recovery}
                  issued={detail.manualPreparation.issued}
                  choices={detail.manualPreparation.choices}
                />
              ) : null}
              {preparationRecovery ? (
                <ManagedScenarioAutomationControl
                  key={`automator:${preparationRecovery?.candidateHash ?? 'dispatch'}`}
                  recovery={preparationRecovery}
                  journeyId={journeyId}
                  stateHash={stateHash}
                  enabled={workerEnabled}
                  provider={workerProvider}
                  role="AUTOMATOR"
                />
              ) : null}
            </section>
          }
          {presentation.allPrepared ||
          (!presentation.needsRepreparation && presentation.requestedExecutionConsentCount > 0)
            ? run
            : null}
        </>
      )
    case 'EXECUTION':
      return run
    case 'TRIAGE':
    case 'REPORT_REVIEW':
    case 'CLOSED':
      return (
        <>
          {
            <section className="space-y-3" id={hasReport ? undefined : 'triage'} tabIndex={-1}>
              <TriageReportPanel
                projectId={projectId}
                journeyId={journeyId}
                retainedNotes={retainedNotes}
                stage={stage}
                stateHash={stateHash}
                triage={triage}
                compact={hasReport}
              />
              {stage !== 'CLOSED' &&
              (execution.cycles.length > 0 ||
                presentation.requestedExecutionConsentCount > 0 ||
                execution.proposals.some(p => ['PROPOSED', 'APPROVED'].includes(p.status))) ? (
                hasReport &&
                !execution.consents.some(c => ['REQUESTED', 'GRANTED'].includes(c.status)) &&
                !execution.proposals.some(p => ['PROPOSED', 'APPROVED'].includes(p.status)) ? (
                  <details className="space-y-2">
                    <summary className="app-focus w-fit cursor-pointer rounded-sm text-sm">
                      Run details and reruns
                    </summary>
                    {run}
                  </details>
                ) : (
                  run
                )
              ) : null}
              {stage === 'TRIAGE' && detail.operatorTriageAvailable ? (
                <OperatorTriageControl journeyId={journeyId} stateHash={stateHash} />
              ) : null}
              {detail.triageRecovery ? (
                <ManagedTriageControl
                  journeyId={journeyId}
                  stateHash={stateHash}
                  enabled={false}
                  provider={workerProvider}
                  recovery={detail.triageRecovery}
                />
              ) : null}
            </section>
          }
          {stage === 'TRIAGE' ? null : (
            <ClosurePanel
              projectId={projectId}
              key={closure.reportHash ?? journeyId}
              journeyId={journeyId}
              stateHash={stateHash}
              closure={closure}
              compact={hasReport}
            />
          )}
        </>
      )
    default:
      return null
  }
}

async function shownPreparedCapsules(detail: Detail, projectId: string) {
  const { stage, journeyId, activeCycleId } = detail.journey.journey
  if (!detail.automation?.materializations.length) return new Set<string>()
  if (stage === 'AUTOMATION')
    return new Set(
      detail.automation.materializations.flatMap(item =>
        item.cycleId === activeCycleId && item.preparedCapsule?.status === 'PREPARED' ? [item.preparedCapsule.id] : [],
      ),
    )
  const latest = detail.execution.cycles.at(-1)
  if (!latest) return new Set<string>()
  const cycle = await prisma.qualityJourneyExecutionCycle.findFirst({
    where: { id: latest.id, journeyId, targetProjectId: projectId },
    select: { preparedCapsulesJson: true },
  })
  const bindings = cycle ? (JSON.parse(cycle.preparedCapsulesJson) as Array<{ preparedCapsuleId: string }>) : []
  return new Set(bindings.map(binding => binding.preparedCapsuleId))
}

function currentAnalysisReview(detail: Detail) {
  const { journeyId, stage, stateHash, analysisReviewHash, activeRevisionIds } = detail.journey.journey
  const analysis = detail.activeAnalysis
  if (stage !== 'ANALYSIS_REVIEW' || !analysis || analysis.decision) return undefined
  if (
    analysis.publication?.reviewHash !== analysisReviewHash ||
    analysis.analysisRevisionId !== activeRevisionIds.analysis
  )
    return undefined
  return chatAnalysisReviewSchema.safeParse({
    journeyId,
    revisionId: analysis.analysisRevisionId,
    discoveryTargetUrl: detail.discoverySetup?.suggestedTargetUrl,
    reviewHash: analysisReviewHash,
    stateHash,
  }).data
}

function currentScenarioReview(detail: Detail) {
  const { journeyId, stage, stateHash } = detail.journey.journey
  const portfolio = detail.scenarios?.portfolio
  if (stage !== 'SCENARIO_REVIEW' || !portfolio || detail.placement === null || detail.placement?.conflict)
    return undefined
  return chatScenarioReviewSchema.safeParse({
    placementHash: detail.placement?.hash,
    journeyId,
    portfolioId: portfolio.artifactId,
    portfolioRevisionId: portfolio.artifactRevisionId,
    portfolioHash: portfolio.contentHash,
    reviewHash: portfolio.reviewHash,
    stateHash,
    pendingScenarioRevisionIds: portfolio.scenarios
      .filter(scenario => !scenario.decisions.length)
      .map(scenario => scenario.scenarioRevisionId)
      .sort(),
  }).data
}

function journeyReviewBindings(detail: Detail, questionAvailable: boolean) {
  const { journeyId, stateHash } = detail.journey.journey
  const { activeAnalysis } = detail
  const question = activeAnalysis?.questions.find(item => item.required && !item.answers.length)
  return {
    analysisQuestion:
      questionAvailable && question && activeAnalysis
        ? chatAnalysisQuestionSchema.safeParse({
            journeyId,
            revisionId: activeAnalysis.id,
            questionId: question.questionId,
            stateHash,
          }).data
        : undefined,
    analysisReview: currentAnalysisReview(detail),
    scenarioReview: currentScenarioReview(detail),
  }
}

/** The report covers the requirements that its own assignment froze, not whatever is approved now. */
function readReviewedRequirements(
  report: NonNullable<Detail['triage']>['reports'][number]['report'],
  assignments: NonNullable<Detail['triage']>['assignments'],
) {
  const source = assignments.find(
    item => item.inputHash === report.inputHash && item.executionCycleId === report.executionCycleId,
  )
  return source?.input.analysis.content.requirements.flatMap(({ requirementId, statement }) => {
    const row = report.coverage.find(item => item.requirementId === requirementId)
    return row ? [{ ...row, statement }] : []
  })
}

async function verifiedRunReport(cycle: Detail['execution']['cycles'][number], projectId: string) {
  if (!cycle.evidence.length) return null
  for (const run of cycle.testRuns) {
    if (run.status !== 'COMPLETED' || run.diagnostic) continue
    const summary = await summarizeRunEvidence(run.runId, undefined, undefined, {
      id: run.testRunId,
      targetProjectId: projectId,
    }).catch(error => {
      if (error instanceof ServiceError && error.code === 'NOT_FOUND') return null
      throw error
    })
    if (summary?.reportByteVerification === 'verified' && summary.evidenceHealth === 'valid')
      return withProjectScope(`/test-runs/${encodeURIComponent(run.testRunId)}`, projectId)
  }
  return null
}

export default async function QualityJourneyDetailPage({ params, searchParams }: PageProps) {
  const [{ journeyId }, parameters] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(parameters ? parameters.project : undefined)
  const before = Number(parameters?.before)
  const beforeOrdinal = Number.isSafeInteger(before) && before > 0 ? before : undefined
  const scope = { journeyId, targetProjectId: project.id }
  const record = await getQualityJourney(scope).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') return notFound()
    throw error
  })
  if (record.journey.stage === 'CLOSED' && parameters?.view !== 'timeline' && !beforeOrdinal)
    return <JourneyFinalReport journeyId={journeyId} projectId={project.id} />
  const [[detail, closure, initialSnapshot], thread] = await Promise.all([
    (async () => {
      const detail = await loadJourneyDetail(journeyId, project.id, record)
      const closure = await getQualityJourneyClosure(scope)
      const snapshot = await getQualityJourneyStatusSnapshot(scope)
      return [detail, closure, snapshot] as const
    })(),
    readJourneyConversation(scope, beforeOrdinal),
  ]).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') return notFound()
    throw error
  })
  const { activeAnalysis, answerable, journey, execution, requirementSummary } = detail
  const access = detail.designer ? await readJourneyAccess(scope, prisma) : null
  const presentation = detailPresentation(detail, closure)
  const managedActive = journey.journey.hostingMode === 'APP_SERVER_LOCAL_V1' && journey.journey.status === 'ACTIVE'
  const journeyReturnTo = `/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(project.id)}#current-work`

  const stage = journey.journey.stage
  const assistantStage = ['ANALYSIS', 'DISCOVERY', 'SCENARIO_DESIGN', 'AUTOMATION', 'TRIAGE'].includes(stage)
  const selectedProvider = managedJourneyProvider(journey.journey)
  const providerScope = { targetProjectId: project.id, returnTo: journeyReturnTo }
  const providerChoices =
    managedActive && assistantStage ? await readCurrentManagedJourneyProviderChoices(providerScope) : null
  const selectedReadiness = providerChoices?.readiness[selectedProvider]
  const agentEnabled = selectedReadiness?.ready
  const activeRunStates = new Set(execution.cycles.map(cycle => cycle.status))
  let executionActivity: ExecutionActivity | undefined
  if (stage === 'EXECUTION') {
    if (execution.cycles.some(cycle => cycle.testRuns.some(run => run.diagnostic?.duplicateLaunchPrevented)))
      executionActivity = 'attention'
    else if (activeRunStates.has('CANCELLING')) executionActivity = 'stopping'
    else if (activeRunStates.has('RUNNING')) executionActivity = 'running'
    else if (activeRunStates.has('RESERVED')) {
      const reserved = execution.cycles.find(cycle => cycle.status === 'RESERVED')
      executionActivity = retryDiscoveryState(reserved?.retryDiscovery) ?? 'reserved'
    }
  }
  const legacy = journey.journey.hostingMode === 'EXTERNAL_LEGACY'
  const paused = journey.journey.status === 'PAUSED'
  const coverageBlocked = coverageSections(presentation.portfolio?.coverageRationale ?? '').questions.length > 0
  const scenarioPending =
    stage === 'SCENARIO_REVIEW' &&
    presentation.portfolio?.scenarios.some(
      row => !row.decisions.length && (coverageBlocked || scenarioGaps(row).blocked),
    )
  const hasQuestion =
    answerable &&
    (journey.journey.unresolvedQuestionIds.length > 0 ||
      Boolean(activeAnalysis?.questions.some(question => question.required && !question.answers.length)))
  const focus = currentJourneyFocus(detail)
  const showAgentSetup =
    managedActive &&
    assistantStage &&
    selectedReadiness?.ready === false &&
    !hasQuestion &&
    !journey.blockers.length &&
    !presentation.allPrepared &&
    !presentation.requestedExecutionConsentCount &&
    !detail.operatorTriageAvailable &&
    !detail.manualPreparation &&
    !['MANUAL_REQUIRED', 'RECOVERY_REQUIRED', 'INSPECTING'].includes(detail.discoveryCaptureStatus ?? '') &&
    initialSnapshot?.runtimeStatus !== 'RECOVERY' &&
    initialSnapshot?.runtimeStatus !== 'RUNNING' &&
    !initialSnapshot?.activity?.running
  const checkAlternatives = showAgentSetup && detail.attempts.length === 0
  const title = requirementSummary.split('\n')[0].slice(0, 100)
  const displayTitle = thread?.conversation.title || journeyDisplayTitle(requirementSummary)
  const focusHasDecisionCard =
    (focus.destination === 'analysis' && Boolean(activeAnalysis)) ||
    (focus.kind === 'review-changes' && stage === 'SCENARIO_REVIEW')
  const threadPath = withProjectScope(`/quality-journeys/${encodeURIComponent(journeyId)}`, project.id)
  const firstOrdinal = thread?.messages[0]?.ordinal ?? 1
  const canReply = !paused && !legacy && !journey.blockers.length && !beforeOrdinal
  const chatExecution =
    canReply && thread && ['AUTOMATION', 'EXECUTION'].includes(stage)
      ? await readJourneyChatFocus({
          projectId: project.id,
          journeyId,
          savedConversationId: thread.conversation.id,
          // JourneyCurrentWork already includes the preparation count and recovery details.
          showPreparationStatus: false,
        })
      : null
  const showChatRun =
    chatExecution &&
    (stage === 'EXECUTION' ||
      presentation.allPrepared ||
      (!presentation.needsRepreparation && 'runPermissionReview' in chatExecution))
  const bindings = canReply ? journeyReviewBindings(detail, hasQuestion) : undefined
  const latestCycle = execution.cycles.at(-1)
  const runReport =
    stage === 'TRIAGE' && latestCycle && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(latestCycle.status)
      ? {
          cycleId: journey.journey.activeCycleId,
          href: await verifiedRunReport(latestCycle, project.id),
        }
      : undefined
  const showingResults = ['TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(stage)
  const evidence =
    showingResults && latestCycle && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(latestCycle.status)
      ? await readJourneyRunEvidence({ journeyId, targetProjectId: project.id })
      : null
  const recordedResults =
    evidence && evidence.latestCycleId === latestCycle?.id ? await withSortedFailures(evidence.runs, project.id) : []
  const hasReport = recordedResults.length > 0
  const reportItem = detail.triage?.reports.find(
    item =>
      item.report.reportRevisionId === detail.triage.activeReportRevisionId &&
      item.report.executionCycleId === latestCycle?.id,
  )
  const activeReport = reportItem?.report
  const reviewedRequirements = activeReport && readReviewedRequirements(activeReport, detail.triage?.assignments ?? [])
  const receiptInTranscript =
    activeAnalysis &&
    thread?.messages.some(
      message =>
        message.role === 'APPRAISE' && message.content === analysisApprovalReceiptText(activeAnalysis.revision),
    )
  const capsuleIds = await shownPreparedCapsules(detail, project.id)
  const prepared = await readPreparedScenarioData(
    { journeyId, projectId: project.id },
    detail.automation?.materializations.filter(item => capsuleIds.has(item.preparedCapsule?.id ?? '')) ?? [],
  )
  const nativeReview = process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
  const nativeEngine: 'playwright' | 'selenium' | undefined =
    project.automationFramework === 'PLAYWRIGHT'
      ? 'playwright'
      : project.automationFramework === 'SELENIUM'
        ? 'selenium'
        : undefined
  const exportScope =
    allowsPreparedExport(detail.journey.journey) &&
    prepared.some(item => (nativeReview || item.sourceExport?.eligible) && item.capsuleHash)
      ? {
          journeyId,
          projectId: project.id,
          environments: await preparedExportEnvironments(project.id),
          nativeReview,
          nativeEngine,
          localProject: project.kind === 'LOCAL_WORKSPACE',
        }
      : undefined
  const stageMessages = thread?.stageMessages ?? []
  const groupedMessageIds = new Set(stageMessages.map(message => message.id))
  const runMessages = executionMessages(latestCycle, recordedResults)
  const stageActivity = projectJourneyStageActivity(journey.events, detail.attempts, journey.workItems)
  const conversationPath = thread ? `/conversations/${thread.conversation.id}` : threadPath

  const transcript = thread?.messages.map((message, index) => {
    if (!legacy && groupedMessageIds.has(message.id)) return null
    if (
      message.records.some(
        record => record.journeyDraftId && record.kind === 'QUALITY_JOURNEY' && record.destination === 'create',
      )
    ) {
      if (thread.confirmedJourneyId !== journeyId) return null
      return (
        <li key={message.id}>
          <ChatChoiceReceipt
            question={displayTitle}
            primary="Start journey"
            selected
            href={threadPath + '#current-work'}
          />
        </li>
      )
    }
    const previous = thread.messages[index - 1]
    return (
      <ConversationMessageItem
        key={message.id}
        nextStepRequest={previous?.role === 'USER' && !previous.context ? previous.content : undefined}
        message={
          message.context?.kind === 'QUALITY_JOURNEY' && message.context.id === journeyId
            ? { ...message, context: null }
            : message
        }
        projectId={project.id}
        conversationPath={conversationPath}
        inJourney
      />
    )
  })
  const firstFollowup = thread?.messages.findIndex(
    message =>
      message.role === 'USER' &&
      message.ordinal > 1 &&
      message.context?.kind === 'QUALITY_JOURNEY' &&
      message.context.id === journeyId,
  )
  const discussionStart = firstFollowup != null && firstFollowup >= 0 ? firstFollowup : transcript?.length
  const latest = thread?.messages.at(-1)
  const unanswered =
    !beforeOrdinal &&
    latest?.role === 'USER' &&
    latest.ordinal > 1 &&
    !latest.file &&
    latest.context?.kind === 'QUALITY_JOURNEY' &&
    latest.context.id === journeyId
      ? latest.content
      : undefined

  const stageStatus = !(hasReport && stage === 'CLOSED') && !detail.designer?.permission && (
    <JourneyActivity
      stage={stage}
      status={journey.journey.status}
      legacy={legacy}
      revision={stage === 'ANALYSIS' && Boolean(activeAnalysis?.decision || detail.previousAnalyses.length)}
      readyToRun={stage === 'AUTOMATION' && presentation.allPrepared}
      analyzingEnabled={agentEnabled}
      reviewing={Boolean(currentAnalysisReview(detail))}
      designStatus={
        detail.designer?.automatic && detail.designer.interruptedPage
          ? 'RECOVERING_PAGE'
          : detail.designer?.automatic && detail.designer.retryInspection
            ? 'RUNNING'
            : detail.designer?.targetChoice
              ? 'QUESTIONS'
              : detail.designer?.interruptedPage
                ? 'RETRY'
                : detail.designer?.issues?.some(i => i.open && i.kind === 'regression')
                  ? 'REGRESSION'
                  : detail.designer?.searchRequest && !detail.designer.permission
                    ? 'SEARCH_EXAMPLES'
                    : detail.designer?.retryInspection
                      ? 'RETRY'
                      : needsCriteriaChange(detail.designer)
                        ? 'CRITERIA_CHANGE'
                        : (detail.designer?.discoveryRecovery ?? detail.designer?.status)
      }
      discoveryCaptureStatus={detail.designer ? undefined : (detail.discoveryCaptureStatus ?? undefined)}
      awaitingReportReview={detail.operatorTriageAvailable}
      runReport={runReport}
      awaitingTestPlan={Boolean(detail.manualPreparation?.issued)}
      executionActivity={executionActivity}
      question={hasQuestion}
      scenarioPending={scenarioPending}
      blocked={journey.blockers.length > 0}
      consent={presentation.requestedExecutionConsentCount > 0}
      lastEvent={journey.events.at(-1)?.eventType}
      lastEventAt={journey.events.at(-1)?.createdAt.toISOString()}
    />
  )
  const distributePanels = showingResults && !legacy && !beforeOrdinal
  const designerPanel = detail.designer &&
    !legacy &&
    (detail.designer.permission || !['INTAKE', 'ANALYSIS', 'ANALYSIS_REVIEW'].includes(stage)) && (
      <JourneyDesigner
        view={detail.designer}
        journeyId={journeyId}
        projectId={project.id}
        stateHash={journey.journey.stateHash}
        preparing={stage === 'AUTOMATION'}
        watchPreparation={
          stage === 'AUTOMATION' &&
          !presentation.allPrepared &&
          !detail.designer.checkpoints.some(
            item => item.operation === 'preparation_recheck' && item.status === 'VERIFIED',
          )
        }
        editable={
          ['ANALYSIS', 'DISCOVERY', 'AUTOMATION'].includes(stage) &&
          managedActive &&
          !journey.blockers.length &&
          !beforeOrdinal
        }
      />
    )
  // Findings and questions come first while design is under way. Afterwards the panel only holds details.
  const designerFirst =
    !distributePanels &&
    (Boolean(detail.designer?.permission) ||
      !(['SCENARIO_REVIEW', 'EXECUTION'].includes(stage) || (stage === 'AUTOMATION' && presentation.allPrepared)))
  const exploredPages = detail.designer?.preview && ['ANALYSIS', 'ANALYSIS_REVIEW'].includes(stage) && (
    <details className="text-xs text-muted-foreground">
      <summary className="app-focus w-fit cursor-pointer rounded">
        Pages explored · {detail.designer.preview.filter(page => page.observed).length} of{' '}
        {detail.designer.preview.length}
      </summary>
      {!detail.designer.preview.length && <p>No eligible page matched this environment.</p>}
      {detail.designer.preview.map(page => (
        <p key={page.path} className="mt-2 break-words">
          <strong>{page.path}</strong> · {page.partial && <span>Partial view · </span>}
          {page.observed
            ? page.controls.map(c => [c.role, c.name].filter(Boolean).join(' ')).join(', ') ||
              'No visible controls found'
            : 'Could not verify this page'}
        </p>
      ))}
    </details>
  )
  const cockpitPanel = latestCycle &&
    !showChatRun &&
    ['EXECUTION', 'TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(stage) && (
      <JourneyRunCockpit projectId={project.id} runs={latestCycle.testRuns} />
    )
  const preparedPanel = prepared.length > 0 && (
    <>
      <PreparedScenarioLinks scenarios={prepared} />
      <details className="space-y-3">
        <summary className="app-focus w-fit cursor-pointer rounded-md text-xs text-muted-foreground">
          Inspect prepared actions
        </summary>
        <PreparedScenarioFlow
          key={JSON.stringify(prepared.map(scenario => scenario.capsuleId))}
          scenarios={prepared}
          exportScope={exportScope}
        />
      </details>
    </>
  )
  // Keep a single revision-bound set of controls, immediately after discussion.
  const reviewInDiscussion = Boolean(
    !beforeOrdinal &&
    (bindings?.analysisReview || bindings?.scenarioReview) &&
    firstFollowup != null &&
    firstFollowup >= 0 &&
    thread?.messages.findLast(message => !groupedMessageIds.has(message.id))?.role === 'APPRAISE',
  )
  const approvalReceipt =
    activeAnalysis?.decision?.decision === 'APPROVED' &&
    stage !== 'ANALYSIS' &&
    !receiptInTranscript &&
    activeAnalysis.analysisRevisionId === journey.journey.activeRevisionIds.analysis ? (
      <AnalysisApprovalReceipt revision={activeAnalysis.revision} />
    ) : null
  const currentWork = (
    <div className="space-y-3">
      {!paused &&
      !legacy &&
      !journey.blockers.length &&
      !detail.designer?.permission &&
      focus.kind !== 'activity' &&
      !hasReport ? (
        <JourneyFocusCard
          focus={focus}
          onlyWhenStale={focusHasDecisionCard || (focus.kind === 'run-permission' && Boolean(showChatRun))}
        />
      ) : null}
      <div
        className={
          showAgentSetup ? 'space-y-2 rounded-xl border border-warning-border bg-warning-surface p-4' : undefined
        }
      >
        {providerChoices?.refreshing && (
          <JourneyProviderReadinessRefresh
            initial={providerChoices}
            scope={providerScope}
            provider={selectedProvider}
            checkAlternatives={checkAlternatives}
          />
        )}
        {legacy || beforeOrdinal ? stageStatus : null}
        {showAgentSetup ? (
          <div className="space-y-2 text-sm">
            <p className="max-w-prose text-muted-foreground">
              {selectedReadiness?.reason} Your Journey and brief are saved. The setup page will check what you can do
              next.
            </p>
            {selectedReadiness ? (
              <Button nativeButton={false} size="sm" render={<Link href={selectedReadiness.settingsHref} />}>
                {selectedReadiness.actionLabel ?? 'Check assistant setup'}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {managedActive && detail.designer && ['ANALYSIS', 'DISCOVERY', 'AUTOMATION'].includes(stage) && (
        <JourneyLiveBrowser journeyId={journeyId} projectId={project.id} />
      )}
      {managedActive && ['ANALYSIS', 'ANALYSIS_REVIEW'].includes(stage) ? (
        <AnalysisRecoveryControl journeyId={journeyId} />
      ) : null}
      {managedActive && <RequestRetryControl journeyId={journeyId} />}
      {paused && execution.cycles.some(c => ['RUNNING', 'RESERVED', 'CANCELLING'].includes(c.status)) ? (
        <p className="rounded-lg border border-warning-border bg-warning-surface p-3 text-sm text-warning">
          A test run is still stopping.
        </p>
      ) : null}
      {legacy && !presentation.hasClosureReceipt ? (
        <section id="hosting" aria-label="Managed hosting ownership">
          <ManagedJourneyOwnershipControl journeyId={journeyId} projectId={project.id} />
        </section>
      ) : null}
      {!paused && !legacy && journey.blockers.length > 0 ? <BlockerCard blockers={journey.blockers} /> : null}
      {hasReport && (
        <div id="triage" tabIndex={-1}>
          <JourneyResultsReport
            key={latestCycle?.id}
            runs={recordedResults}
            requirements={reviewedRequirements}
            closable={stage === 'REPORT_REVIEW'}
            gaps={reportItem?.gaps?.map(gap => {
              const row = activeReport?.coverage.find(item => item.requirementId === gap.requirementId)
              return { ...gap, scenarioRevisionIds: row?.scenarioRevisionIds, testRunIds: row?.testRunIds ?? [] }
            })}
            scope={{ projectId: project.id, journeyId }}
            browser={latestCycle && browsers[latestCycle.browserEngine]}
            inspectionOnly={inspectionOnly(prepared, recordedResults, latestCycle)}
            runCount={latestCycle?.testRuns.length}
            risks={activeReport?.residualRisks ?? []}
            recommendations={activeReport?.recommendations ?? []}
          />
        </div>
      )}
      {activeReport &&
        journey.journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
        ['REPORT_REVIEW', 'CLOSED'].includes(stage) && (
          <InvestigatorPanel
            key={activeReport.reportRevisionId + '-' + (parameters?.investigationScenario ?? '')}
            initialScenarioId={parameters?.investigationScenario}
            journeyId={journeyId}
            reportId={activeReport.reportRevisionId}
            active={stage === 'REPORT_REVIEW' && managedActive}
          />
        )}
      {stage === 'AUTOMATION' && (
        <PinnedStage scope={{ targetProjectId: project.id, journeyId }} point="BEFORE_EXECUTION" />
      )}
      {latestCycle && ['TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(stage) && (
        <PinnedStage
          scope={{ targetProjectId: project.id, journeyId, executionCycleId: latestCycle.id }}
          point="AFTER_RESULTS"
        />
      )}
      {!!detail.selectedRegressions.length && (
        <details id="selected-regressions" className="my-3 rounded-xl border p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            Selected regressions · {detail.selectedRegressions.length}
          </summary>
          {detail.selectedRegressions.map((item, index) => (
            <div className="mt-3 space-y-1 border-t pt-3" key={index}>
              <h3 className="font-medium">{item.title}</h3>
              <p>{item.action}</p>
              <p>
                <span className="text-muted-foreground">Expected </span>
                {item.expected}
              </p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">{item.feature || 'Source'}</summary>
                {item.source}
              </details>
            </div>
          ))}
        </details>
      )}
      {designerFirst ? designerPanel : null}
      {!paused && !legacy && !detail.designer?.permission ? (
        <JourneyCurrentWork
          compactReview={reviewInDiscussion}
          detail={detail}
          presentation={presentation}
          projectId={project.id}
          closure={closure}
          hasReport={hasReport}
          runCard={showChatRun ? chatExecution.card : undefined}
        />
      ) : null}
      {!distributePanels ? (
        <>
          {cockpitPanel}
          {exploredPages}
          {designerFirst ? null : designerPanel}
          {preparedPanel}
        </>
      ) : null}
    </div>
  )

  return (
    <JourneyStatusObservationProvider
      initialSnapshot={initialSnapshot}
      renderedPreparationReady={presentation.allPrepared}
      renderedQuestionCount={stage === 'ANALYSIS' ? journey.journey.unresolvedQuestionIds.length : undefined}
      liveProgress={managedActive}
      unifiedDesign={Boolean(detail.designer)}
      journeyId={journeyId}
      projectId={project.id}
      stage={journey.journey.stage}
      stateHash={journey.journey.stateHash}
      version={journey.journey.version}
    >
      <ChatLiveTurnProvider key={journeyId}>
        <ConversationViewport
          savedPromptIds={thread?.messages.map(message => message.id)}
          followRevision={stage + ':' + journey.journey.version}
          label="Journey conversation"
          followLatest={!beforeOrdinal}
          reviewAnchor={
            beforeOrdinal
              ? undefined
              : stage === 'REPORT_REVIEW'
                ? 'triage'
                : stage === 'ANALYSIS_REVIEW'
                  ? 'analysis'
                  : stage === 'SCENARIO_REVIEW'
                    ? 'scenarios'
                    : undefined
          }
          journeyArtifacts={{ journeyId, projectId: project.id }}
          header={
            <header className="space-y-4 pb-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-0 flex-[1_1_12rem] space-y-1">
                  <JourneyStageLabel
                    scenarioPending={scenarioPending}
                    unifiedDesign={Boolean(detail.designer)}
                    stage={stage}
                    question={hasQuestion}
                  />
                  <h1
                    aria-label={displayTitle}
                    className="flex items-center gap-2 break-words text-xl font-semibold tracking-tight sm:text-2xl"
                  >
                    {journey.journey.hostingMode === 'APP_SERVER_LOCAL_V1' && (
                      <ProviderIcon provider={selectedProvider} label />
                    )}
                    <span className="min-w-0">{displayTitle}</span>
                  </h1>
                  <TemplateProvenance projectId={project.id} journeyId={journeyId} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {recordedResults.length > 0 && (
                    <Button nativeButton={false} size="sm" variant="outline" render={<a href="#run-results" />}>
                      <ListChecks aria-hidden="true" />
                      View run results
                    </Button>
                  )}
                  {journeyStudioEnabled && (
                    <Button
                      variant="outline"
                      size="sm"
                      nativeButton={false}
                      render={
                        <Link
                          href={withProjectScope(
                            `/quality-journeys/${encodeURIComponent(journeyId)}/stages`,
                            project.id,
                          )}
                        />
                      }
                    >
                      Journey stages
                    </Button>
                  )}
                  <JourneyRecoveryPanel
                    journeyId={journeyId}
                    preparationStopped={initialSnapshot?.activity?.preparationFailure?.stepIssue}
                    status={journey.journey.status}
                    stateHash={journey.journey.stateHash}
                    version={journey.journey.version}
                  />
                </div>
              </div>
              {access && (
                <JourneyAccess
                  key={access.id}
                  journeyId={journeyId}
                  id={access.id}
                  environment={access.environment}
                  origin={access.origin}
                />
              )}
            </header>
          }
          composer={
            <ConversationComposer
              conversationId={thread?.conversation.id}
              projectId={project.id}
              initialContext={{ kind: 'QUALITY_JOURNEY', id: journeyId, title }}
              journey={{
                id: journeyId,
                unanswered,
                provider: selectedProvider === 'CODEX' ? undefined : selectedProvider,
                model: journey.journey.managedWorkerModel ?? undefined,
                answerChoices: hasQuestion
                  ? activeAnalysis?.questions.find(question => question.required && !question.answers.length)
                      ?.suggestedAnswers
                  : undefined,
                open: openJourneyConversationAction.bind(null, project.id, journeyId),
              }}
              journeyAutonomy={
                managedActive && stage !== 'CLOSED' ? { journeyId, autonomy: journey.journey.autonomy } : undefined
              }
              {...bindings}
              rerunReview={beforeOrdinal ? undefined : latestRerunReview(thread?.messages ?? [])}
              runPermissionReview={
                chatExecution && 'runPermissionReview' in chatExecution ? chatExecution.runPermissionReview : undefined
              }
              runStopReview={
                chatExecution && 'runStopReview' in chatExecution
                  ? runStopReviewSchema.safeParse(chatExecution.runStopReview).data
                  : undefined
              }
            />
          }
        >
          {stage === 'CLOSED' && (
            <Link
              className="app-focus text-sm text-info underline"
              href={withProjectScope('/quality-journeys/' + encodeURIComponent(journeyId), project.id)}
            >
              View Journey Report
            </Link>
          )}
          {stage === 'REPORT_REVIEW' && <p className="text-sm text-warning">Draft results · Pending human review</p>}
          {firstOrdinal > 1 && (
            <Link
              className="app-focus w-fit rounded-lg text-sm text-selection hover:underline"
              href={`${threadPath}&before=${firstOrdinal}`}
            >
              Older messages
            </Link>
          )}
          {beforeOrdinal && (
            <Link className="app-focus w-fit rounded-lg text-sm text-selection hover:underline" href={threadPath}>
              Latest messages
            </Link>
          )}
          <ol aria-label="Conversation messages" className="space-y-5">
            {thread ? (
              transcript?.slice(0, discussionStart)
            ) : (
              <li aria-label="Your original brief">
                <p className={userMessageClass}>{requirementSummary}</p>
              </li>
            )}
          </ol>
          {!beforeOrdinal && <ProjectCoverage projectId={project.id} journeyId={journeyId} stage={stage} />}
          <JourneyHistory detail={detail} projectId={project.id} closed={presentation.hasClosureReceipt} />
          {!legacy && (
            <JourneyStageTimeline
              designNeedsAttention={Boolean(
                (!detail.designer?.automatic &&
                  (detail.designer?.retryInspection || detail.designer?.issues?.some(i => i.open))) ||
                detail.designer?.discoveryRecovery,
              )}
              question={
                hasQuestion ||
                Boolean(detail.designer?.targetChoice || detail.designer?.searchRequest?.discovery?.needsMessage)
              }
              working={
                detail.designer?.status === 'RUNNING' ||
                Boolean(detail.designer?.automatic && !detail.designer.permission) ||
                detail.discoveryCaptureStatus === 'INSPECTING' ||
                executionActivity === 'running' ||
                executionActivity === 'retryChecking' ||
                executionActivity === 'stopping'
              }
              unifiedDesign={Boolean(detail.designer)}
              stageStatus={beforeOrdinal ? undefined : stageStatus}
              stageContent={
                distributePanels
                  ? {
                      SCENARIO_DESIGN: designerPanel,
                      AUTOMATION: preparedPanel,
                      EXECUTION: cockpitPanel,
                    }
                  : undefined
              }
              hasReport={hasReport}
              taskMessages={{
                AUTOMATION: preparationMessages(prepared, detail.designer?.checkpoints),
                EXECUTION: runMessages.steps,
              }}
              runningTestIds={
                stage === 'EXECUTION'
                  ? latestCycle?.testRuns.filter(run => run.status === 'RUNNING').map(run => run.testRunId)
                  : undefined
              }
              discussion={
                transcript && discussionStart !== undefined && discussionStart < transcript.length ? (
                  <div className="space-y-5">
                    <ol aria-label="Journey discussion" className="space-y-5">
                      {transcript.slice(discussionStart)}
                    </ol>
                    {approvalReceipt}
                  </div>
                ) : (
                  approvalReceipt
                )
              }
              externalFocus={Boolean(beforeOrdinal)}
              currentWork={beforeOrdinal ? undefined : currentWork}
              activity={stageActivity}
              followLive={!beforeOrdinal}
              isPartialHistory={Boolean(beforeOrdinal || firstOrdinal > 1)}
              lastSavedOrdinal={thread?.messages.at(-1)?.ordinal ?? 0}
              messages={[
                ...stageMessages,
                ...runMessages.messages.map((content, index) => ({
                  id: 'run-message-' + index,
                  ordinal: index,
                  content,
                  stage: 'EXECUTION' as const,
                })),
              ]}
              stage={stage}
              status={journey.journey.status}
            />
          )}
          {managedActive &&
          !detail.designer?.permission &&
          !detail.designer?.discoveryRecovery &&
          (!detail.designer ||
            detail.designer.automatic ||
            !['DISCOVERY', 'AUTOMATION'].includes(stage) ||
            ['READY', 'WAITING'].includes(detail.designer.status)) ? (
            <ManagedJourneyProgression
              journeyId={journeyId}
              stateHash={journey.journey.stateHash}
              discoveryCaptureStatus={detail.discoveryCaptureStatus}
            />
          ) : null}
          {legacy || beforeOrdinal ? (
            <>
              <section id="current-work" aria-label="Current journey focus">
                {currentWork}
              </section>
              {legacy && transcript && discussionStart !== undefined && discussionStart < transcript.length && (
                <ol aria-label="Journey discussion" className="space-y-5">
                  {transcript.slice(discussionStart)}
                </ol>
              )}
            </>
          ) : null}
        </ConversationViewport>
      </ChatLiveTurnProvider>
    </JourneyStatusObservationProvider>
  )
}

function BlockerCard({
  blockers,
}: {
  blockers: Array<{
    id: string
    reasonCode: string
    summary: string
    requiredResolution: string
    responsibleActor: string
    safeResumeCommand: string
  }>
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CircleAlert aria-hidden="true" className="size-4 text-warning" />
          What needs attention
        </CardTitle>
      </CardHeader>
      <CardContent>
        {blockers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No active blockers.</p>
        ) : (
          <ul className="space-y-3">
            {blockers.map(blocker => (
              <li className="rounded-lg border border-warning-border bg-warning-surface p-3" key={blocker.id}>
                <p className="text-sm font-medium">{blocker.summary}</p>
                <p className="mt-2 text-xs text-muted-foreground">How to resolve it: {blocker.requiredResolution}</p>
                <details className="mt-2 text-muted-foreground">
                  <summary className="cursor-pointer text-xs">Details</summary>
                  <p className="mt-1 font-mono text-[11px] text-warning">{blocker.reasonCode}</p>
                  <p className="mt-1 text-xs">Responsible actor: {blocker.responsibleActor}</p>
                  <p className="mt-1 break-all font-mono text-[11px]">
                    Canonical resumption: {blocker.safeResumeCommand}
                  </p>
                </details>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

const historyEventLabels = new Map<string, string>([
  ['JOURNEY_CREATED', 'Journey created'],
  ['ANALYSIS_SUBMITTED', 'Test approach saved'],
  ['ANALYSIS_ANSWERED', 'Brief question answered'],
  ['DISCOVERY_COMPLETED', 'Inspection finished'],
  ['WORK_COMPLETED', 'Assigned work finished'],
  ['OPERATIONAL_PAUSE', 'Journey paused'],
  ['OPERATIONAL_RESUME', 'Journey resumed'],
  ['ENDED_REQUEST_RETRY_REQUESTED', 'Agent request sent again'],
  ['RETAINED_REPORT_RECOVERY_REQUESTED', 'Saved report recovery requested'],
  ['OPERATIONAL_PAUSE_CLEANUP', 'Paused work closed out'],
  ['COMMAND_PUBLISH_RUN_RESULT', 'Run result recorded'],
])

function Timeline({
  events,
  unifiedDesign,
}: {
  unifiedDesign?: boolean
  events: Array<{ id: string; sequence: number; eventType: string; createdAt: Date }>
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck aria-hidden="true" className="size-4 text-primary" />
          Activity history
        </CardTitle>
      </CardHeader>
      <CardContent>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No events have been recorded.</p>
        ) : (
          <ol className="space-y-3">
            {events.map(event => (
              <li className="border-l border-border pl-3" key={event.id}>
                <p className="text-sm font-medium">
                  {unifiedDesign && event.eventType === 'DISCOVERY_COMPLETED'
                    ? 'Design evidence collected'
                    : (historyEventLabels.get(event.eventType) ?? 'Journey activity recorded')}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">{event.createdAt.toLocaleString()}</p>
                <details className="mt-1 text-muted-foreground">
                  <summary className="cursor-pointer text-[11px]">Details</summary>
                  <p className="mt-1 break-all font-mono text-[11px]">
                    Event {event.sequence} · {event.eventType} · {event.id}
                  </p>
                </details>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}
