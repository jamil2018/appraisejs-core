import { readReviewPlacement } from '@/services/coordinator/reviewed-placement'
import { hasVerifiedPreparedIntent, preparedIntentRelations } from '@/services/coordinator/prepared-approved-intent'
import Link from 'next/link'
import { getOperatorTriageAvailable } from '@/services/coordinator/app-managed-triage-service'
import { getQualityJourneyAnalysis } from '@/services/coordinator/quality-journey-analysis-service'
import { getQualityJourneyClosure } from '@/services/coordinator/quality-journey-closure-service'
import { readCriteriaCheck } from '@/services/coordinator/journey-design-preflight'
import { getQualityJourneyAnalysisDiscoverySetup } from '@/services/coordinator/quality-journey-managed-discovery-setup'
import { getQualityJourneyDiscovery } from '@/services/coordinator/quality-journey-discovery-service'
import { getQualityJourneyExecution } from '@/services/coordinator/quality-journey-execution-service'
import { qualityJourneyRemediationScope } from '@/services/coordinator/quality-journey-remediation-scope'
import { getQualityJourneyScenarioPortfolio } from '@/services/coordinator/quality-journey-scenario-service'
import { getQualityJourney } from '@/services/coordinator/quality-journey-service'
import { getQualityJourneyTriage } from '@/services/coordinator/quality-journey-triage-service'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { ServiceError } from '@/services/shared/errors'
import prisma from '@/config/db-config'
import type { ChatAnalysisQuestion, ChatAnalysisReview } from '@/lib/conversation/analysis-review'
import type { RunStopReview } from '@/lib/conversation/run-stop-review'
import type { RunPermissionReview } from '@/lib/conversation/workspace-request'
import { chatScenarioReviewSchema, type ChatScenarioReview } from '@/lib/conversation/scenario-review'
import { readConversationExecution } from '@/services/conversation/conversation-execution-service'
import { readConversationJourneyEvidence } from '@/services/conversation/conversation-journey-evidence'
import { withSortedFailures } from '@/services/report/sorted-failures'

import { AnalysisApprovalReceipt } from './analysis-approval-receipt'
import { AutomationMaterializationStatus } from './automation-materialization-status'
import { ChatJourneyResultCard } from './chat-journey-result-card'
import { ChatRunActivityCard } from './chat-run-activity-card'
import { ChatRunActivityRefresh } from './chat-run-activity-refresh'
import { ChatRunApproval } from './chat-run-approval'
import { ChatRunPermissionCard } from './chat-run-permission-card'
import { ChatRunRequest, ChatRunRequestForm } from './chat-run-request'
import { ClosurePanel } from './closure-panel'
import { JourneyExecutionConsentControls, JourneyRerunProgress } from './journey-execution-status'
import { JourneyFocusCard } from './journey-focus-card'
import { analysisCriterionChanges, currentJourneyAnalysis, currentJourneyFocus } from './journey-focus-data'
import { OperatorTriageControl } from './operator-triage-control'
import { ChatAnalysisReviewCard } from './proposed-checks-card'
import { analysisReviewEvent } from './proposed-checks-event'
import { toAnalysisRevisionView } from './quality-journey-view-model'
import { ScenarioPortfolioReview } from './scenario-portfolio-review'
import { TriageReportPanel } from './triage-report-panel'

type JourneyChatFocusView = {
  observation: {
    projectId: string
    journeyId: string
    stage: string
    version: number
    stateHash: string
    executionCycleId?: string
    liveProgress: boolean
    autonomy: JourneyAutonomy
  }
  card: React.ReactNode
  analysisQuestion?: ChatAnalysisQuestion
  analysisReview?: ChatAnalysisReview
  scenarioReview?: ChatScenarioReview
  runPermissionReview?: RunPermissionReview
  runStopReview?: RunStopReview
}

export async function readJourneyChatFocus({
  projectId,
  journeyId,
  savedConversationId,
  showPreparationStatus = true,
}: {
  projectId: string
  journeyId: string
  savedConversationId?: string
  showPreparationStatus?: boolean
}): Promise<JourneyChatFocusView | null> {
  const scope = { journeyId, targetProjectId: projectId }
  const journey = await getQualityJourney(scope).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') return null
    throw error
  })
  if (!journey) return null
  const observation: JourneyChatFocusView['observation'] = {
    projectId,
    journeyId,
    stage: journey.journey.stage,
    liveProgress: journey.journey.hostingMode === 'APP_SERVER_LOCAL_V1' && journey.journey.status === 'ACTIVE',
    version: journey.journey.version,
    stateHash: journey.journey.stateHash,
    autonomy: journey.journey.autonomy,
  }
  const chatExecution = savedConversationId
    ? await readConversationExecution({ ...scope, conversationId: savedConversationId })
    : null
  const execution = chatExecution?.execution ?? (await getQualityJourneyExecution(scope))
  const latestCycle = execution.cycles.at(-1)
  observation.executionCycleId = latestCycle?.id
  const stage = journey.journey.stage
  const resultsHref = `/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}#triage`
  const evidence =
    savedConversationId && latestCycle && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(latestCycle.status)
      ? await readConversationJourneyEvidence({ ...scope, conversationId: savedConversationId })
      : null
  const evidenceRuns =
    evidence && evidence.latestCycleId === latestCycle?.id ? await withSortedFailures(evidence.runs, projectId) : []
  const result = evidenceRuns.length ? (
    <ChatJourneyResultCard runs={evidenceRuns} scope={{ projectId, journeyId }} journeyHref={resultsHref} />
  ) : null
  const activity = latestCycle ? (
    <>
      <ChatRunActivityCard
        cycle={latestCycle}
        projectId={projectId}
        journeyId={journeyId}
        journeyPaused={journey.journey.status === 'PAUSED'}
        stateHash={
          savedConversationId && journey.journey.hostingMode !== 'EXTERNAL_LEGACY' ? observation.stateHash : undefined
        }
        canProposeRerun={
          ['TRIAGE', 'REPORT_REVIEW'].includes(stage) && ['COMPLETED', 'CANCELLED'].includes(latestCycle.status)
        }
        historyOnly={stage === 'CLOSED'}
      />
      <ChatRunActivityRefresh active={['RESERVED', 'RUNNING', 'CANCELLING'].includes(latestCycle.status)} />
    </>
  ) : null
  if (
    journey.blockers.length ||
    journey.journey.status === 'PAUSED' ||
    journey.journey.hostingMode === 'EXTERNAL_LEGACY'
  )
    return {
      observation,
      card:
        (activity ? (
          <>
            {activity}
            {result}
          </>
        ) : null) ??
        (chatExecution?.permission && savedConversationId ? (
          <ChatRunPermissionCard
            permission={chatExecution.permission}
            projectId={projectId}
            journeyId={journeyId}
            autonomy={observation.autonomy}
          />
        ) : null),
    }

  const [analysis, triage, scenarios] = await Promise.all([
    getQualityJourneyAnalysis(scope),
    getQualityJourneyTriage(scope),
    ['SCENARIO_REVIEW', 'AUTOMATION'].includes(stage)
      ? getQualityJourneyScenarioPortfolio(scope).catch(error => {
          if (error instanceof ServiceError && error.code === 'NOT_FOUND') return null
          throw error
        })
      : null,
  ])
  const { revision, view: activeAnalysis } = currentJourneyAnalysis(journey, analysis)
  const focus = currentJourneyFocus({
    journey,
    activeAnalysis,
    execution,
    triage,
    scenarios,
  })
  const href = `/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}#${focus.destination}`
  const permission = chatExecution?.permission
  if (savedConversationId && permission && (stage === 'AUTOMATION' || !latestCycle)) {
    const actionablePermission = permission.status === 'REQUESTED' && !permission.stale && !permission.expired
    const replacementEnvironments =
      stage === 'AUTOMATION' && (permission.stale || permission.expired)
        ? await prisma.environment.findMany({
            where: { targetProjectId: projectId, archivedAt: null },
            select: { id: true, name: true },
            orderBy: { name: 'asc' },
          })
        : null
    return {
      observation,
      ...(actionablePermission
        ? {
            runPermissionReview: {
              journeyId,
              executionConsentId: permission.id,
              expectedScopeHash: permission.scopeHash,
            },
          }
        : {}),
      card: (
        <ChatRunPermissionCard
          autonomy={observation.autonomy}
          permission={permission}
          projectId={projectId}
          journeyId={journeyId}
          action={
            ['REQUESTED', 'GRANTED'].includes(permission.status) && !permission.stale && !permission.expired ? (
              <ChatRunApproval
                conversationId={savedConversationId}
                journeyId={journeyId}
                executionConsentId={permission.id}
                expectedScopeHash={permission.scopeHash}
                resumeGrantedAttempt={permission.status === 'GRANTED'}
              />
            ) : null
          }
          replacement={
            replacementEnvironments && (
              <ChatRunRequestForm
                conversationId={savedConversationId}
                journeyId={journeyId}
                expectedStateHash={journey.journey.stateHash}
                environments={replacementEnvironments}
              />
            )
          }
        />
      ),
    }
  }
  if (savedConversationId && latestCycle && journey.journey.stage === 'EXECUTION') {
    const stopAvailable =
      journey.journey.status === 'ACTIVE' &&
      ['RESERVED', 'RUNNING'].includes(latestCycle.status) &&
      latestCycle.testRuns.every(run => !run.diagnostic)
    return {
      observation,
      ...(stopAvailable
        ? {
            runStopReview: { journeyId, executionCycleId: latestCycle.id, expectedStateHash: observation.stateHash },
          }
        : {}),
      card: (
        <>
          {activity}
          {result}
        </>
      ),
    }
  }
  if (savedConversationId && journey.journey.stage === 'AUTOMATION') {
    const portfolio = scenarios?.portfolio
    const materializationScope = { ...scope, cycleId: journey.journey.activeCycleId, portfolioRecordId: portfolio?.id }
    const [[materializations, incompleteMaterializations], environments, remediation] = await Promise.all([
      portfolio
        ? prisma.$transaction([
            // Exclude missing or foreign artifacts before Prisma loads the required relation.
            prisma.qualityJourneyAutomationMaterialization.findMany({
              where: { ...materializationScope, artifact: { is: scope } },
              include: preparedIntentRelations,
            }),
            prisma.qualityJourneyAutomationMaterialization.findMany({
              where: { ...materializationScope, artifact: { isNot: scope } },
              select: { scenarioRevisionId: true },
            }),
          ])
        : ([[], []] as const),
      prisma.environment.findMany({
        where: { targetProjectId: projectId, archivedAt: null },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      qualityJourneyRemediationScope(journeyId, journey.journey.activeCycleId, prisma),
    ])
    const scenarioRevisionIds =
      portfolio?.scenarios
        .filter(
          scenario =>
            scenario.decisions.some(decision => decision.decision === 'APPROVED') &&
            (!remediation || remediation.scenarioRevisionIds.includes(scenario.scenarioRevisionId)),
        )
        .map(scenario => scenario.scenarioRevisionId) ?? []
    const preparation = materializations.map(item => ({
      ...item,
      preparationVerified: hasVerifiedPreparedIntent(item),
    }))
    const prepared = new Set(preparation.filter(item => item.preparationVerified).map(item => item.scenarioRevisionId))
    const ready = scenarioRevisionIds.length > 0 && scenarioRevisionIds.every(id => prepared.has(id))
    const incompletePreparation = incompleteMaterializations.some(
      item => scenarioRevisionIds.includes(item.scenarioRevisionId) && !prepared.has(item.scenarioRevisionId),
    )
    return {
      observation,
      card: (
        <div className="space-y-3">
          {showPreparationStatus && (
            <AutomationMaterializationStatus
              context={
                scenarioRevisionIds.length
                  ? { materializations: preparation, scenarioRevisionIds, incompletePreparation }
                  : null
              }
              projectId={projectId}
              journeyId={journeyId}
            />
          )}
          {ready ? (
            <ChatRunRequest
              conversationId={savedConversationId}
              journeyId={journeyId}
              expectedStateHash={journey.journey.stateHash}
              environments={environments}
            />
          ) : (
            <JourneyFocusCard focus={focus} href={href} />
          )}
        </div>
      ),
    }
  }
  if (savedConversationId && stage === 'DISCOVERY') {
    const discovery = await getQualityJourneyDiscovery(scope)
    const current = discovery.revisions.find(revision => revision.id === discovery.activeDiscoveryRevisionId)
    return {
      observation,
      card: (
        <JourneyFocusCard
          focus={{
            ...focus,
            title: 'Inspect the target app',
            summary: current
              ? 'The approved inspection scope is ready in the Journey.'
              : 'Waiting for the approved inspection scope.',
            action: 'Open target inspection',
          }}
          href={href}
        />
      ),
    }
  }
  if (savedConversationId && stage === 'SCENARIO_REVIEW' && scenarios) {
    const portfolio = scenarios.portfolio
    const placement = await readReviewPlacement(
      prisma,
      portfolio,
      projectId,
      journeyId,
      stage,
      journey.journey.hostingMode,
    )
    const reviewed = chatScenarioReviewSchema.safeParse({
      placementHash: placement?.hash,
      journeyId,
      portfolioId: portfolio.artifactId,
      portfolioRevisionId: portfolio.artifactRevisionId,
      portfolioHash: portfolio.contentHash,
      reviewHash: portfolio.reviewHash,
      stateHash: observation.stateHash,
      pendingScenarioRevisionIds: portfolio.scenarios
        .filter(scenario => !scenario.decisions.length)
        .map(scenario => scenario.scenarioRevisionId)
        .sort(),
    })
    return {
      observation,
      scenarioReview: placement !== null && !placement?.conflict && reviewed.success ? reviewed.data : undefined,
      card: (
        <ScenarioPortfolioReview
          placement={placement}
          autonomy={observation.autonomy}
          key={portfolio.reviewHash ?? portfolio.artifactRevisionId}
          portfolio={portfolio}
          journeyId={journeyId}
          stage={stage}
          stateHash={observation.stateHash}
        />
      ),
    }
  }
  const reviewHash = activeAnalysis?.publication?.reviewHash
  const question = activeAnalysis?.questions.find(item => item.required && item.answers.length === 0)
  if (
    savedConversationId &&
    focus.kind === 'question' &&
    activeAnalysis &&
    question &&
    journey.journey.analysisReviewHash &&
    (stage === 'ANALYSIS_REVIEW' || (stage === 'ANALYSIS' && !activeAnalysis.publication))
  ) {
    const expected = {
      conversationId: savedConversationId,
      projectId,
      journeyId,
      revisionId: activeAnalysis.analysisRevisionId,
      reviewHash: journey.journey.analysisReviewHash,
    }
    const event = analysisReviewEvent({
      ...expected,
      kind: 'question',
      revision: activeAnalysis.revision,
      includedScope: activeAnalysis.scope.included,
      prompt: question.prompt,
      rationale: question.rationale,
      choices: question.suggestedAnswers ?? [],
      selectionMode: question.selectionMode,
    })
    return {
      observation,
      analysisQuestion: {
        journeyId,
        revisionId: activeAnalysis.id,
        questionId: question.questionId,
        stateHash: observation.stateHash,
      },
      card: <ChatAnalysisReviewCard events={[event]} expected={expected} />,
    }
  }
  if (
    focus.kind === 'proposed-checks' &&
    savedConversationId &&
    revision &&
    activeAnalysis &&
    activeAnalysis.analysisRevisionId === journey.journey.activeRevisionIds.analysis &&
    reviewHash &&
    reviewHash === journey.journey.analysisReviewHash
  ) {
    const expected = {
      conversationId: savedConversationId,
      projectId,
      journeyId,
      revisionId: activeAnalysis.analysisRevisionId,
      reviewHash,
    }
    const setup = await getQualityJourneyAnalysisDiscoverySetup({ journeyId, targetProjectId: projectId })
    const unsupported = (await readCriteriaCheck(prisma, { journeyId, targetProjectId: projectId }))?.unsupported.length
    const base = {
      ...expected,
      revision: activeAnalysis.revision,
      includedScope: activeAnalysis.scope.included,
      approvable:
        !activeAnalysis.decision && journey.journey.unresolvedQuestionIds.length === 0 && setup.ready && !unsupported,
    }
    const predecessor = analysis.revisions.find(item => item.id === revision.predecessorRevisionId)
    const event = analysisReviewEvent(
      predecessor?.publication
        ? {
            ...base,
            kind: 'review-changes',
            changes: analysisCriterionChanges(
              toAnalysisRevisionView(predecessor).obligations,
              activeAnalysis.obligations,
            ),
          }
        : { ...base, kind: 'proposed-checks', checks: activeAnalysis.acceptanceSignals },
    )
    return {
      observation,
      analysisReview: {
        journeyId,
        revisionId: expected.revisionId,
        reviewHash,
        stateHash: observation.stateHash,
        ...(setup.suggestedTargetUrl ? { discoveryTargetUrl: setup.suggestedTargetUrl } : {}),
      },
      card: (
        <>
          <ChatAnalysisReviewCard events={[event]} expected={expected} />
          {unsupported ? (
            <Link
              className="text-sm text-primary underline underline-offset-4"
              href={`/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}#analysis`}
            >
              Review {unsupported === 1 ? 'a criterion' : `${unsupported} criteria`} Appraise can’t check
            </Link>
          ) : setup.needsTargetUrl ? (
            <Link
              className="text-sm text-primary underline underline-offset-4"
              href={`/quality-journeys/${encodeURIComponent(journeyId)}?project=${encodeURIComponent(projectId)}#analysis`}
            >
              Choose the page this Journey should check
            </Link>
          ) : setup.suggestedTargetUrl ? (
            <p className="break-all text-sm text-muted-foreground">
              {setup.pages
                ? `Pages to check · ${setup.pages.join(', ')}`
                : `Page to check · ${setup.suggestedTargetUrl}`}
            </p>
          ) : null}
        </>
      ),
    }
  }
  if (savedConversationId && focus.kind === 'proposed-checks') return { observation, card: null }
  const [closure, operatorTriage] = await Promise.all([
    savedConversationId && ['REPORT_REVIEW', 'CLOSED'].includes(stage) ? getQualityJourneyClosure(scope) : null,
    savedConversationId && stage === 'TRIAGE' ? getOperatorTriageAvailable(scope) : false,
  ])
  const rerunProposals = savedConversationId && ['TRIAGE', 'REPORT_REVIEW'].includes(stage) ? execution.proposals : []
  const rerunEnvironments = rerunProposals.some(item => ['PROPOSED', 'APPROVED'].includes(item.status))
    ? await prisma.environment.findMany({
        where: { targetProjectId: projectId, archivedAt: null },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      })
    : []
  return {
    observation,
    card: (
      <>
        {stage !== 'ANALYSIS' &&
          activeAnalysis?.decision?.decision === 'APPROVED' &&
          activeAnalysis.analysisRevisionId === journey.journey.activeRevisionIds.analysis && (
            <AnalysisApprovalReceipt revision={activeAnalysis.revision} />
          )}
        {savedConversationId && latestCycle && ['TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(stage) && activity}
        {focus.kind === 'result-evidence' && result ? result : <JourneyFocusCard focus={focus} href={href} />}
        {operatorTriage && <OperatorTriageControl journeyId={journeyId} stateHash={observation.stateHash} />}
        {savedConversationId && rerunProposals.length > 0 && (
          <section aria-label="Selective reruns" className="space-y-3">
            <JourneyRerunProgress
              proposals={rerunProposals}
              environments={rerunEnvironments}
              journeyId={journeyId}
              stateHash={observation.stateHash}
            />
            <JourneyExecutionConsentControls
              consents={execution.consents.filter(consent => !consent.scope.chatConversationId)}
              environments={rerunEnvironments}
              journeyId={journeyId}
            />
          </section>
        )}
        {savedConversationId && stage === 'REPORT_REVIEW' && triage.activeReportRevisionId && (
          <TriageReportPanel
            projectId={projectId}
            journeyId={journeyId}
            stage={stage}
            stateHash={observation.stateHash}
            triage={triage}
          />
        )}
        {closure && (
          <ClosurePanel
            projectId={projectId}
            key={closure.reportHash ?? journeyId}
            journeyId={journeyId}
            stateHash={observation.stateHash}
            closure={closure}
          />
        )}
      </>
    ),
  }
}

export async function JourneyChatFocus(props: { projectId: string; journeyId: string }) {
  return (await readJourneyChatFocus(props))?.card ?? null
}
