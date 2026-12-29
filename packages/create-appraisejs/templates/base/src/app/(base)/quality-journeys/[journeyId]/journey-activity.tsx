'use client'

import { useContext } from 'react'
import { StageMessageContext } from './stage-messages'
import { AgentWorking, type AgentWork } from '@/components/agent-activity/agent-activity'
import type { ManagedWorkerProgressKind } from '@/lib/quality-journey/managed-progress'
import { Check, CircleAlert } from 'lucide-react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { journeyStageName } from '@/lib/quality-journey/journey-stages'
import { cn } from '@/lib/utils'
import { useJourneyStatusFreshness, useJourneyStatusObservationContext } from './journey-status-observation'

export function JourneyStageLabel({
  stage,
  question,
  scenarioPending,
  unifiedDesign,
}: {
  stage: string
  question: boolean
  scenarioPending?: boolean
  unifiedDesign?: boolean
}) {
  const { snapshot } = useJourneyStatusObservationContext()
  const current = snapshot?.lifecycle.stage ?? stage
  const display = snapshot?.presentation
  const status =
    scenarioPending && current === 'SCENARIO_REVIEW' && snapshot?.lifecycle.status !== 'PAUSED'
      ? 'Needs input'
      : display?.statusLabel
  const label =
    unifiedDesign && ['DISCOVERY', 'SCENARIO_DESIGN', 'SCENARIO_REVIEW'].includes(current)
      ? current === 'SCENARIO_REVIEW'
        ? 'Scenario review'
        : 'Scenario design'
      : (display?.stageLabel ?? journeyStageName(current))
  const needsAnswer = snapshot ? snapshot.attention.unresolvedQuestionCount > 0 : question
  return (
    <p className="text-xs font-medium text-muted-foreground">
      {needsAnswer && current === 'ANALYSIS' ? 'Question' : label}
      {status && status !== 'Active' ? ` · ${status}` : null}
    </p>
  )
}

const designActivity = {
  WAITING: 'Preparing the designer',
  AUTHORIZE: 'Checking the approved page',
  CRITERIA_CHANGE: 'The criteria need a change',
  RUNNING: 'Checking the approved examples',
  RECOVERING_PAGE: 'Retrying the interrupted page load',
  QUESTIONS: 'Choose the control to check',
  ATTENTION: 'Some checks need attention',
  REGRESSION: 'Potential regressions found',
  SEARCH_EXAMPLES: 'Test data needs attention',
  RETRY: 'Page check needs a retry',
  READY: 'Browser checks complete. Preparing scenarios.',
  REFRESH: 'Scenario design paused after an update',
  BLOCKED: 'Project resources need review',
  PAUSED: 'Design paused at a saved checkpoint',
  UNKNOWN: 'The designer needs help reconciling an action',
}

const executionLabels = {
  attention: 'Test run needs attention',
  stopping: 'Stopping the test run',
  running: 'Running approved tests',
  reserved: 'Waiting for the test run to start',
  retryPermission: 'Allow discovery to start the retry',
  retryChecking: 'Checking the approved pages before the retry',
  retryStopped: 'Discovery stopped before the tests started',
  retryUnknown: 'Discovery outcome unknown. Check the latest checkpoint.',
}
export type ExecutionActivity = keyof typeof executionLabels

type Activity = {
  stage: string
  revision: boolean
  readyToRun: boolean
  analyzingEnabled: boolean | undefined
  reviewing: boolean
  status: string
  legacy: boolean
  question: boolean
  scenarioPending?: boolean
  discoveryCaptureStatus?: string | null
  designStatus?: keyof typeof designActivity
  awaitingTestPlan?: boolean
  awaitingReportReview?: boolean
  runReport?: { cycleId: string; href: string | null }
  executionActivity?: ExecutionActivity
  blocked: boolean
  consent: boolean
  lastEvent?: string
  lastEventAt?: string
}

const inspectionHelp = {
  FRAME_PRESENT: 'The starting page contains an embedded frame. Use a public page that opens directly.',
  CAPTURE_UNAVAILABLE:
    'The browser couldn’t capture the page. Check that the starting page stays open and finishes loading.',
  UNSTABLE_PAGE: 'The page kept changing during inspection. Wait for the app to settle, then retry.',
  NO_PUBLIC_CONTROLS:
    'The page loaded only partly and no usable controls were visible. Check that the page works when signed out.',
  UNREACHABLE:
    'Check that the app is running and the page loads in a private window. If the server is starting up, wait a moment and retry.',
  SIGN_IN_REQUIRED: 'This page requires sign-in. Check whether the starting page is available to signed-out visitors.',
  REDIRECT_BLOCKED: 'The starting page redirects. Check that the project URL points directly to a public page.',
  BLOCKED:
    'The page tried to navigate or connect outside the approved scope. Check that it works on the selected origin.',
  INCOMPLETE:
    'Open the starting page in a private window. Check that it loads fully without signing in or redirecting.',
}
const agentSetupLabel = 'The selected assistant needs setup'
const availableRunReport = 'The run report is available. The agent’s analysis is unavailable.'

function activityLabel(state: Activity, runtime?: string | null, role?: string, inspecting?: string) {
  if (state.status === 'CLOSED' || state.stage === 'CLOSED') return 'Journey complete'
  if (state.status === 'PAUSED') return 'Paused by the user'
  if (state.legacy) return 'Ready to continue this journey in Appraise'
  if (state.stage === 'AUTOMATION' && state.awaitingTestPlan) return 'Waiting for a reviewed test plan'
  if (state.stage === 'TRIAGE' && state.awaitingReportReview) return 'Test run complete. Review the results.'
  if (runtime === 'RECOVERY') {
    if (state.stage === 'DISCOVERY' && role === 'SCOUT') return 'Page captured. The agent couldn’t finish reviewing it.'
    if (state.stage === 'DISCOVERY' && role === 'RESOURCE_EXPLORER')
      return 'The agent couldn’t finish reviewing project resources.'
    if (state.stage === 'AUTOMATION') return 'Test preparation stopped before the checks were ready.'
    if (state.stage === 'TRIAGE') {
      if (state.runReport?.href) return availableRunReport
      if (state.runReport) return 'The agent’s analysis is unavailable. Appraise couldn’t verify a saved run report.'
      return 'The agent’s analysis is unavailable. Check Test results for recorded evidence.'
    }
    return 'Agent stalled. Recovery is needed to continue.'
  }
  if (state.blocked) return 'Action needed to continue'
  if (state.question) return 'Waiting for your answer'
  if (
    (state.stage === 'DISCOVERY' ||
      (state.stage === 'AUTOMATION' &&
        ['ATTENTION', 'REGRESSION', 'RETRY', 'RECOVERING_PAGE'].includes(state.designStatus ?? ''))) &&
    state.designStatus &&
    runtime !== 'RUNNING'
  )
    return designActivity[state.designStatus]
  if (state.stage === 'DISCOVERY') {
    switch (state.discoveryCaptureStatus) {
      case 'INSPECTING':
        return 'Inspecting the approved page'
      case 'MANUAL_REQUIRED':
        return 'Choose a page or complete sign-in to continue inspection'
      case 'RECOVERY_REQUIRED':
        return 'Page inspection was interrupted'
      case 'READY':
        return 'Waiting to inspect the approved page'
    }
  }
  if (state.consent) return 'Waiting for permission to run tests'
  if (state.executionActivity) return executionLabels[state.executionActivity]
  if (state.readyToRun) return 'Tests ready to run'
  if (state.stage === 'ANALYSIS_REVIEW' && state.reviewing) return 'Ready to review acceptance criteria'
  if (state.stage === 'SCENARIO_REVIEW')
    return state.scenarioPending ? 'Resolve the open steps before approving scenarios' : 'Ready to review scenarios'
  if (state.stage === 'REPORT_REVIEW') return 'Ready to review results'
  if (runtime === 'RUNNING') {
    if (state.stage === 'ANALYSIS' && inspecting) return inspecting
    const work: Record<string, string> = {
      ANALYSIS: state.revision ? 'Revising acceptance criteria' : 'Working on acceptance criteria',
      DISCOVERY:
        role === 'RESOURCE_EXPLORER' ? 'Checking reusable test steps and locators' : 'Reviewing captured page evidence',
      SCENARIO_DESIGN: 'Designing test scenarios',
      AUTOMATION: 'Preparing tests',
      TRIAGE: 'Reviewing test evidence',
    }
    return work[state.stage] ?? 'Agent working'
  }
  if (
    state.analyzingEnabled === false &&
    ['ANALYSIS', 'DISCOVERY', 'SCENARIO_DESIGN', 'AUTOMATION', 'TRIAGE'].includes(state.stage)
  )
    return agentSetupLabel
  if (state.stage === 'EXECUTION') return 'Check the test run below'
  if (runtime === 'BLOCKED') return 'Waiting for the agent to become available'
  if (runtime === 'UNOBSERVED') return 'Waiting for a confirmed start'
  return 'Waiting for agent'
}

function liveWork(
  state: Activity,
  message: string,
  progress?: ManagedWorkerProgressKind,
  phase?: string,
  role?: string,
): [AgentWork, string] {
  if (phase === 'INSPECTING' || (!phase && progress === 'INSPECTING'))
    return ['browser', phase ? message : 'Inspecting the connected app']
  if (progress === 'CHECKING_RESPONSE') return ['verify', 'Checking the response']
  if (progress === 'RESPONSE_STARTED') {
    if (state.stage === 'SCENARIO_DESIGN') return ['layout', 'Building the scenario review']
    if (state.stage === 'ANALYSIS') return ['write', 'Drafting acceptance criteria']
    if (state.stage === 'AUTOMATION') return ['write', 'Writing test steps']
    if (state.stage === 'TRIAGE') return ['write', 'Summarizing test results']
    return ['write', 'Writing the inspection summary']
  }
  if (progress === 'DISPATCHING') return ['query', 'Handing the assignment to the agent']
  if (progress === 'VERIFYING_ACCOUNT') return ['query', 'Checking the selected account']
  if (progress === 'RUNTIME_STARTING') return ['connect', 'Starting the agent']
  if (progress === 'RUNTIME_REUSED') return ['layout', 'Reusing the verified provider setup']
  if (progress === 'SENDING_REQUEST') return ['query', 'Sending the assignment']
  if (progress === 'REQUEST_SENT') return ['search', 'Waiting for the agent’s response']
  if (progress === 'TURN_STARTED') return ['search', 'The agent is working on the assignment']
  if (progress === 'ASSIGNMENT_PREPARED' && !phase) return ['query', 'Preparing the agent request']
  if (state.stage === 'DISCOVERY') return [role === 'RESOURCE_EXPLORER' ? 'query' : 'search', message]
  if (state.stage === 'SCENARIO_DESIGN') return ['layout', message]
  if (state.stage === 'AUTOMATION') return ['write', message]
  if (state.stage === 'EXECUTION') return ['run', message]
  if (state.stage === 'TRIAGE') return ['verify', message]
  return [phase === 'WRITING' ? 'write' : 'search', message]
}

export function JourneyActivity(props: Activity) {
  const { work, commentary } = useContext(StageMessageContext)
  const { snapshot, isOutdated } = useJourneyStatusObservationContext()
  const { newerVersionAvailable, loadingNewerVersion, loadNewerVersion } = useJourneyStatusFreshness()
  const activity = snapshot?.activity
  const effectiveStatus = snapshot?.lifecycle.status ?? props.status
  const runReport =
    !snapshot || snapshot.lifecycle.activeCycleId === props.runReport?.cycleId ? props.runReport : undefined
  const currentState =
    snapshot && newerVersionAvailable
      ? {
          ...props,
          runReport,
          stage: snapshot.lifecycle.stage,
          status: effectiveStatus,
          legacy: snapshot.runtimeStatus === null && !snapshot.closed,
          blocked: Boolean(snapshot.attention.activeBlockers.length),
          question: snapshot.attention.unresolvedQuestionCount > 0,
          consent: Boolean(snapshot.attention.awaitingExecutionConsent),
          readyToRun: snapshot.presentation?.preparationReady ?? false,
          executionActivity: undefined,
          reviewing: Boolean(snapshot.lifecycle.analysisReviewHash),
          revision: Boolean(snapshot.lifecycle.activeRevisionIds.analysis),
          analyzingEnabled: props.stage === snapshot.lifecycle.stage ? props.analyzingEnabled : true,
        }
      : {
          ...props,
          runReport,
          status: effectiveStatus,
          readyToRun: snapshot?.presentation?.preparationReady ?? props.readyToRun,
        }
  const interrupted = isOutdated || (props.status !== 'PAUSED' && snapshot?.runtimeStatus === 'RECOVERY')
  const needsProviderReconciliation = Boolean(snapshot?.attention.providerReconciliationRequired)
  const waitingForWorker = Boolean(snapshot?.attention.managedWorkerCapacityReached)
  const inspecting =
    activity?.phase?.kind === 'INSPECTING'
      ? activity.phase.path && activity.phase.path !== '/'
        ? `Inspecting ${activity.phase.path}`
        : 'Inspecting the connected app'
      : undefined
  const confirmedPhase =
    activity?.phase?.kind === 'WRITING'
      ? 'Drafting acceptance criteria'
      : activity?.phase?.retry
        ? `Retrying browser exploration · ${activity.phase.retry} of 2`
        : inspecting
  const lastTime = activity?.completedAt ?? activity?.phase?.at ?? activity?.startedAt ?? props.lastEventAt
  const activityNames: Record<string, string> = {
    REQUIREMENT_ANALYZER: props.revision ? 'criteria revision' : 'requirements analysis',
    SCOUT: 'page inspection review',
    RESOURCE_EXPLORER: 'project resource review',
    TEST_SCENARIO_DESIGNER: 'scenario design',
    AUTOMATOR: 'test preparation',
    TRIAGER: 'test evidence review',
  }
  const lastLabel = activity
    ? (confirmedPhase ?? activityNames[activity.role])
    : props.lastEvent?.replaceAll('_', ' ').toLowerCase()
  const stalled = effectiveStatus === 'ACTIVE' && snapshot?.runtimeStatus === 'RECOVERY' && !isOutdated
  const canAnimate =
    effectiveStatus === 'ACTIVE' &&
    !interrupted &&
    !currentState.awaitingReportReview &&
    !currentState.awaitingTestPlan &&
    !waitingForWorker &&
    !currentState.legacy
  const complete = currentState.status === 'CLOSED' || currentState.stage === 'CLOSED'
  const message =
    isOutdated && effectiveStatus !== 'PAUSED'
      ? 'Connection interrupted. Current agent activity is unknown.'
      : needsProviderReconciliation && effectiveStatus === 'ACTIVE'
        ? 'Queued · This Journey has a dispatch that needs reconciliation'
        : waitingForWorker && effectiveStatus === 'ACTIVE'
          ? 'Queued · Waiting for an available worker'
          : stalled && activity?.browserIssue
            ? activity.browserIssue === 'SIGN_IN_REQUIRED'
              ? 'Sign in to continue exploration'
              : activity.phase?.retry === 2
                ? 'Browser exploration failed after 3 attempts'
                : 'Browser exploration stopped before analysis'
            : stalled && activity?.providerRetryHash
              ? 'ChatGPT didn’t complete this step'
              : stalled && activity?.criteriaSubmissionRejection === 'MISSING_INTAKE_TRACE'
                ? 'Criteria rejected · The selected test environment was missing from the requirements'
                : stalled && activity?.criteriaSubmissionRejection === 'CANONICAL_REJECTED'
                  ? 'Criteria rejected · Appraise could not accept the submitted requirements'
                  : stalled && activity?.criteriaSubmissionInterrupted
                    ? 'Agent stalled while submitting acceptance criteria'
                    : activityLabel(
                        currentState,
                        snapshot?.runtimeStatus === 'RECOVERY'
                          ? 'RECOVERY'
                          : activity?.running
                            ? 'RUNNING'
                            : snapshot?.runtimeStatus,
                        activity?.role,
                        confirmedPhase,
                      )
  const needsAttention =
    isOutdated ||
    needsProviderReconciliation ||
    message === agentSetupLabel ||
    currentState.executionActivity === 'attention' ||
    currentState.executionActivity === 'retryStopped' ||
    currentState.executionActivity === 'retryUnknown' ||
    currentState.executionActivity === 'retryPermission' ||
    (!complete &&
      (stalled ||
        currentState.status === 'PAUSED' ||
        ['RETRY', 'ATTENTION', 'REGRESSION', 'REFRESH', 'BLOCKED', 'SEARCH_EXAMPLES', 'CRITERIA_CHANGE'].includes(
          currentState.designStatus ?? '',
        ) ||
        currentState.blocked ||
        currentState.question ||
        currentState.consent ||
        ['MANUAL_REQUIRED', 'RECOVERY_REQUIRED'].includes(currentState.discoveryCaptureStatus ?? '')))

  const progress = snapshot?.agentProgress
  const activeProgress = progress?.active && (!activity || progress.attemptId === activity.id) ? progress : undefined
  const latest = activeProgress?.events.at(-1)
  let live: [AgentWork, string] | undefined
  if (canAnimate && !needsAttention && !complete && !currentState.readyToRun) {
    if (loadingNewerVersion) live = ['layout', 'Updating the review']
    else if (currentState.executionActivity === 'running' || currentState.executionActivity === 'stopping')
      live = ['run', message]
    else if (
      !activity?.running &&
      (currentState.designStatus === 'RECOVERING_PAGE' ||
        (currentState.stage === 'DISCOVERY' &&
          (currentState.discoveryCaptureStatus === 'INSPECTING' || currentState.designStatus === 'RUNNING')))
    )
      live = ['browser', message]
    else if (
      (activity?.running || activeProgress) &&
      !['ANALYSIS_REVIEW', 'SCENARIO_REVIEW', 'REPORT_REVIEW'].includes(currentState.stage)
    ) {
      live = liveWork(currentState, message, latest, activity?.phase?.kind, activity?.role ?? activeProgress?.role)
      if (commentary && !activity?.phase?.retry && latest !== 'CHECKING_RESPONSE') live[1] = commentary
    }
  }

  if (work && canAnimate && !complete) live = work
  return (
    <section aria-label="Appraise progress" className="space-y-2">
      {live ? (
        <AgentWorking kind={live[0]}>{live[1]}</AgentWorking>
      ) : (
        <div
          role="status"
          className={cn(
            'flex items-center gap-2 text-[13px] leading-5',
            needsAttention ? 'font-medium text-warning' : 'text-muted-foreground',
          )}
        >
          {needsAttention ? (
            <CircleAlert aria-hidden="true" className="size-5 shrink-0 text-warning" />
          ) : complete ? (
            <Check aria-hidden="true" className="size-5 shrink-0 text-success" />
          ) : (
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-info" />
          )}
          {message}
        </div>
      )}
      {message === availableRunReport && runReport?.href ? (
        <Link className="app-focus rounded-sm text-sm underline underline-offset-4" href={runReport.href}>
          View run report
        </Link>
      ) : null}
      {stalled && activity?.providerFailure && <p className="text-sm">{activity.providerFailure}</p>}
      {stalled && activity?.browserIssue && activity.browserIssue !== 'SIGN_IN_REQUIRED' && (
        <p className="text-sm text-muted-foreground">
          {inspectionHelp[activity.browserIssue]} Your brief is saved and hasn’t been sent to the agent.
        </p>
      )}
      {stalled && activity?.criteriaSubmissionRejection === 'MISSING_INTAKE_TRACE' ? (
        <p className="text-sm">
          The agent left out a required reference to the selected test environment. Your brief is saved.
        </p>
      ) : stalled && activity?.criteriaSubmissionRejection === 'CANONICAL_REJECTED' ? (
        <p className="text-sm">Your brief is saved. The criteria need correction before approval.</p>
      ) : stalled && activity?.criteriaSubmissionInterrupted ? (
        <p className="text-sm">
          Appraise couldn’t confirm the revised criteria were saved. Approval is unavailable until the submission is
          recovered.
        </p>
      ) : null}
      {interrupted && lastLabel && lastTime ? (
        <p className="text-sm text-muted-foreground">
          Last recorded: {lastLabel} ·{' '}
          <time suppressHydrationWarning dateTime={lastTime}>
            {new Date(lastTime).toLocaleString()}
          </time>
        </p>
      ) : null}
      {newerVersionAvailable ? (
        <Button
          variant="outline"
          className="border-info-border text-info"
          size="sm"
          disabled={loadingNewerVersion}
          onClick={loadNewerVersion}
        >
          View update
        </Button>
      ) : null}
    </section>
  )
}
