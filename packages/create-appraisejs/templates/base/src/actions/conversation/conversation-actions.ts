'use server'

import { coverageRequest, coverageReply } from '@/services/reconciliation/feature-knowledge'
import prisma from '@/config/db-config'
import { recoverChat } from '@/services/conversation/chat-journal'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { chatAnalysisQuestionSchema, chatAnalysisReviewSchema } from '@/lib/conversation/analysis-review'
import { isCaseDeletionRequest, parseCaseDeletionRequest } from '@/lib/conversation/case-deletion-review'
import { chatContextKinds } from '@/lib/conversation/chat-context'
import { parseChatCommand } from '@/lib/conversation/chat-commands'
import {
  conversationCollaborationReviewSchema,
  parseConversationCollaborationRequest,
} from '@/lib/conversation/collaboration-review'
import { selectEvidenceStep } from '@/lib/conversation/journey-evidence'
import { isRerunApprovalRequest, rerunReviewSchema } from '@/lib/conversation/rerun-review'
import { isRunStopRequest, runStopReviewSchema } from '@/lib/conversation/run-stop-review'
import { chatScenarioReviewSchema, isScenarioApprovalRequest } from '@/lib/conversation/scenario-review'
import { isRunPermissionApprovalRequest } from '@/lib/conversation/workspace-request'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import {
  isCheckoutOrderNumberRequest,
  isAnalysisApprovalRequest,
  isEnvironmentCreateRequest,
  isEnvironmentRenameRequest,
  isCaseFromTemplateRequest,
  isNamedCasesSuiteAddRequest,
  isProjectSwitchRequest,
  isSuiteCreateRequest,
  suiteRequestClarification,
  isJourneyEvidenceRequest,
  parseAnalysisAnswerReply,
  parseAttachedCaseRename,
  parseAttachedCaseSuiteAdd,
  parseNamedCasesSuiteAdd,
  parseExactEnvironmentCreate,
  parseExactEnvironmentRename,
  parseExactCaseFromTemplate,
  parseExactLocatorGroupCreate,
  parseExactLocatorGroupRename,
  parseExactProjectSwitch,
  parseExactModuleRename,
  parseExactSuiteRename,
  parseExactTagCreate,
  parseExactTagRename,
  parseRootModuleCreate,
  isTestDraftRequest,
  parseJourneyTestRequest,
  isExplicitJourneyRequest,
  journeyOfferPrompt,
  journeyTargetPrompt,
} from '@/lib/conversation/workspace-request'
import { workspaceRecordLabel, workspaceRecordPlural } from '@/lib/conversation/workspace-records'
import { answerEntityLookup } from '@/services/workspace-search/workspace-record-search'
import { recognizeWorkspaceAction, unsupportedWorkspaceCommand } from '@/lib/conversation/workspace-action-catalog'
import { answerRunFailure, answerRunFailures } from '@/services/conversation/run-failure-explanation'
import { answerRecentFailures, resolveFailureReference } from '@/services/conversation/failure-chat-references'
import {
  answerChatRerun,
  answerRerunOutcome,
  rerunStartedReply,
  startChatRerun,
} from '@/services/conversation/chat-historical-rerun'
import { finishRerun } from '@/services/test-run/historical-rerun-service'
import { answerRunStatus } from '@/services/conversation/run-status-request'
import { answerNewestRun } from '@/services/conversation/project-insight'
import { answerFeatureResults, featureResultsRequest } from '@/services/conversation/feature-results'
import { answerProjectRunStats } from '@/services/conversation/project-run-stats'
import { countSavedScenarios } from '@/services/test-case/test-case-service'
import { answerSuiteRunRequest } from '@/services/conversation/suite-run-request'
import {
  answerSavedTestRerun,
  answerSavedTestRun,
  answerSavedTestsElsewhere,
  startReadingTestRun,
} from '@/services/conversation/saved-test-run'
import { parseAttachedTestRun } from '@/lib/conversation/saved-test-request'
import { answerTestExport } from '@/services/conversation/test-export-request'
import { answerSuiteCreation } from '@/services/conversation/suite-creation'
import { answerHistoricalRerun } from '@/services/conversation/historical-rerun-request'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { journeyMessageFileSchema } from '@/lib/quality-journey/record-context'
import { answerAuthoringWorkspaceRequest } from '@/services/conversation/authoring-workspace-requests'
import {
  prepareConversationCollaboration,
  readConversationCollaborationOperation,
} from '@/services/conversation/conversation-collaboration-review'
import { readConversationJourneyEvidence } from '@/services/conversation/conversation-journey-evidence'
import {
  approveConversationExecutionWithTurn,
  readConversationExecution,
  stopConversationExecutionWithTurn,
} from '@/services/conversation/conversation-execution-service'
import {
  answerConversationReportRequest,
  parseConversationReportRequest,
} from '@/services/conversation/conversation-report-requests'
import { answerProjectWorkspaceRequest } from '@/services/conversation/project-workspace-requests'
import { bindProjectChatTools } from '@/services/conversation/project-chat-tools'
import {
  appendConversationTurn,
  getLatestConversationCollaborationOperation,
  getLatestConversationJourney,
  getProjectConversation,
  replayConversationTurn,
  type AppendConversationTurnInput,
  type ConversationTurn,
} from '@/services/conversation/conversation-service'
import { loadChatContext } from '@/services/conversation/chat-context-service'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { cleanupRejectedDivergentCollaborationWorktree } from '@/services/repository-collaboration/divergent-reconciliation-service'
import { continueAcceptedCollaborationOperation } from '@/services/repository-collaboration/operation-service'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import { resolveRegisteredTargetProjectByName } from '@/services/target-project/target-project-service'
import { answerWorkspaceRequest } from '@/services/workspace-search/workspace-record-search'

import { chatReplySelectionSchema, type ChatReplySelection } from '@/lib/conversation/reply-selection'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'

import { chatReplyProgress, reportChatActivity } from '@/services/conversation/chat-reply-progress'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'
import { replyToJourneyDiscussion } from '@/services/conversation/journey-discussion'
import { replyToPlainConversationMessage } from './conversation-reply-actions'

const order = z
  .object({
    projectId: qualityJourneyIdentifierSchema,
    conversationId: z.guid().optional(),
    idempotencyKey: z.guid(),
    content: z.string().trim().min(1).max(8000),
    journeyDiscussion: z.literal(true).optional(),
    replySelection: chatReplySelectionSchema.optional(),
    file: journeyMessageFileSchema.optional(),
    analysisReview: chatAnalysisReviewSchema.optional(),
    analysisQuestion: chatAnalysisQuestionSchema.optional(),
    scenarioReview: chatScenarioReviewSchema.optional(),
    collaborationReview: conversationCollaborationReviewSchema.optional(),
    runStopReview: runStopReviewSchema.optional(),
    rerunReview: rerunReviewSchema.optional(),
    runPermissionReview: z
      .object({
        journeyId: qualityJourneyIdentifierSchema,
        executionConsentId: qualityJourneyIdentifierSchema,
        expectedScopeHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      })
      .strict()
      .optional(),
    context: z
      .object({
        kind: z.enum(chatContextKinds),
        id: qualityJourneyIdentifierSchema,
        reportStepId: qualityJourneyIdentifierSchema.optional(),
        shownTitle: z.string().min(1).max(512).optional(),
      })
      .strict()
      .refine(reference => !reference.reportStepId || reference.kind === 'REPORT')
      .optional(),
  })
  .strict()

async function verifyContext(projectId: string, reference: z.infer<typeof order>['context']) {
  if (!reference) return undefined
  const record = await loadChatContext(projectId, reference)
  if (!record) throw new ServiceError('The attached record is unavailable in this project.', 'NOT_FOUND')
  return record
}

function requireRenameContext(context: Awaited<ReturnType<typeof verifyContext>>, shownTitle: string | undefined) {
  if (context?.kind !== 'TEST_CASE') {
    throw new ServiceError('Attach a test scenario before renaming it in chat.', 'VALIDATION')
  }
  if (shownTitle !== context.title) {
    throw new ServiceError('The test scenario name changed. Attach it again to review its current name.', 'CONFLICT')
  }
}

async function answerEvidenceRequest(
  targetProjectId: string,
  conversationId: string | undefined,
  context: Awaited<ReturnType<typeof verifyContext>>,
): Promise<NonNullable<AppendConversationTurnInput['reply']>> {
  const unavailable = { content: 'No verified step evidence is available in this saved Journey chat.' }
  if (!conversationId) return unavailable
  const scope = { targetProjectId, conversationId }
  const journeyId = await getLatestConversationJourney(scope)
  if (!journeyId || (context && (context.kind !== 'QUALITY_JOURNEY' || context.id !== journeyId))) return unavailable
  const evidence = await readConversationJourneyEvidence({ ...scope, journeyId })
  const matched = selectEvidenceStep(evidence.runs.filter(run => run.executionCycleId === evidence.latestCycleId))
  if (!matched) return unavailable
  return {
    content: matched.step.status === 'FAILED' ? 'Here is the recorded failed step.' : 'Here is the recorded step.',
    records: [
      { kind: 'REPORT', id: matched.reportId, reportStepId: matched.step.id, title: matched.step.label.slice(0, 512) },
    ],
  }
}

function savedTurnResponse(turn: ConversationTurn, evidenceRequest: boolean) {
  const evidence = evidenceRequest
    ? turn.messages.flatMap(message => message.records).find(record => record.kind === 'REPORT' && record.reportStepId)
    : undefined
  return {
    success: true as const,
    conversationId: turn.conversation.id,
    ...(chatReplyProgress.getStore() && turn.messages.length ? { messageId: turn.messages[0].id } : {}),
    ...(evidence ? { evidenceHref: workspaceRecordHref(turn.conversation.targetProjectId, evidence) } : {}),
  }
}

async function answerCollaborationRequest(
  request: Exclude<ReturnType<typeof parseConversationCollaborationRequest>, null | { kind: 'DECIDE' }>,
  scope: { targetProjectId: string; conversationId: string; idempotencyKey: string },
): Promise<NonNullable<AppendConversationTurnInput['reply']>> {
  if (request.kind === 'PREPARE') {
    await getProjectConversation({ ...scope, limit: 1 })
    const operation = await prepareConversationCollaboration({
      targetProjectId: scope.targetProjectId,
      intent: request.intent,
      idempotencyKey: `chat:${scope.conversationId}:${scope.idempotencyKey}`,
    })
    if (!operation.id)
      return {
        content:
          'Appraise could not confirm preparation. Check collaboration history before requesting another operation.',
      }
    return {
      content: `Prepared operation recorded with status ${operation.state.toLowerCase().replaceAll('_', ' ')}. Review the exact scope before continuing.`,
      records: [{ kind: 'COLLABORATION', id: operation.id, title: 'Review collaboration operation' }],
    }
  }
  const operationId = await getLatestConversationCollaborationOperation(scope)
  if (!operationId)
    return { content: 'This chat has no saved collaboration operation. Open Collaboration to see project history.' }
  const operation = await readConversationCollaborationOperation(scope.targetProjectId, operationId)
  return {
    content: `The saved operation is ${operation.state.toLowerCase().replaceAll('_', ' ')}.`,
    records: [{ kind: 'COLLABORATION', id: operation.id, title: 'View recorded operation' }],
  }
}

async function answerReportRequest(
  targetProjectId: string,
  request: NonNullable<ReturnType<typeof parseConversationReportRequest>>,
): Promise<NonNullable<AppendConversationTurnInput['reply']>> {
  const result = await answerConversationReportRequest(targetProjectId, request)
  if (result.kind === 'CLARIFY')
    return {
      content:
        'Choose two different report IDs from this project. Send “Compare reports <baseline ID> and <candidate ID>”, or ask “Show recent reports”.',
    }
  if (result.kind === 'COMPARE_LATEST' || result.kind === 'COMPARE_SELECTED') {
    if (!result.comparison) return { content: 'At least two saved reports are needed in this project.' }
    const { baseline, candidate, cases } = result.comparison
    const changed = cases.filter(
      item => item.baseline !== null && item.candidate !== null && item.baseline !== item.candidate,
    ).length
    const displayResult = (value: string) => value.toLowerCase().replaceAll('_', ' ')
    return {
      content: `The baseline recorded ${displayResult(baseline.result)} and the candidate recorded ${displayResult(candidate.result)}. ${changed} ${changed === 1 ? 'test scenario changed' : 'test scenarios changed'} outcome across both runs.`,
      records: [baseline, candidate].map(item => ({
        kind: 'REPORT',
        id: item.reportId,
        title: item.name.slice(0, 512),
      })),
    }
  }
  return {
    content: result.items.length
      ? 'Here are the most recent saved reports in this project.'
      : 'This project has no saved reports.',
    records: result.items.map(item => ({ kind: 'REPORT', id: item.id, title: item.name.slice(0, 512) })),
  }
}

async function answerActivityRequest(
  targetProjectId: string,
  conversationId: string | undefined,
  context: Awaited<ReturnType<typeof verifyContext>>,
) {
  if (!conversationId) return { content: 'Open the saved Journey chat to see its recorded run activity.' }
  const scope = { targetProjectId, conversationId }
  const journeyId = await getLatestConversationJourney(scope)
  if (!journeyId || (context && (context.kind !== 'QUALITY_JOURNEY' || context.id !== journeyId)))
    return { content: 'Open the chat linked to the Journey whose run activity you want to see.' }
  const { execution } = await readConversationExecution({ ...scope, journeyId })
  const cycle = execution.cycles.at(-1)
  if (!cycle) return { content: 'Appraise has no recorded execution for this Journey yet.' }
  const unknown = cycle.testRuns.some(run => run.diagnostic?.duplicateLaunchPrevented)
  return {
    content: unknown
      ? 'Appraise cannot confirm whether the original run is still active. Open the recorded run to check its evidence.'
      : `The latest recorded execution is ${cycle.status.toLowerCase()}.`,
    records: cycle.testRuns.slice(0, 8).map((run, index) => ({
      kind: 'TEST_RUN' as const,
      id: run.testRunId,
      title: `Recorded test run ${index + 1}`,
    })),
  }
}

/** Starting twice returns the same rerun, so a message sent again after a lost response is safe. */
async function answerRerunApproval(
  targetProjectId: string,
  conversationId: string | undefined,
  review: z.infer<typeof order>['rerunReview'],
): Promise<NonNullable<AppendConversationTurnInput['reply']>> {
  if (!conversationId || !review)
    return { content: 'Ask “Rerun that check” first. Appraise then shows exactly what will run before you allow it.' }
  const started = await startChatRerun({ ...review, targetProjectId, conversationId })
  const { work } = started
  if (work) after(() => finishRerun(work))
  return rerunStartedReply(review.testRunId, started.successorRunId)
}

/** Without a connected provider nothing can draft the test, so the person gets the empty editor instead. */
async function isProviderConnected(targetProjectId: string, provider: ChatReplySelection['provider']) {
  const { readiness } = await readCurrentManagedJourneyProviderChoices({ targetProjectId })
  const state = readiness[provider]?.state
  return state !== 'install' && state !== 'sign_in'
}

async function answerLocalWorkspaceRequest(
  action: ReturnType<typeof recognizeWorkspaceAction>,
  scope: { targetProjectId: string; content: string; conversationId?: string },
  context: Awaited<ReturnType<typeof verifyContext>>,
  /** Set when the message may go on to this provider, which can then use project tools. */
  provider?: ChatReplySelection['provider'],
): Promise<AppendConversationTurnInput['reply']> {
  const { targetProjectId, content, conversationId } = scope
  if (isRunPermissionApprovalRequest(content)) {
    const journeyId = conversationId
      ? await getLatestConversationJourney({ targetProjectId, conversationId })
      : undefined
    return journeyId
      ? {
          content:
            'Review the current Run permission card before allowing tests. Open the Journey to request a fresh scope if needed.',
          records: [{ kind: 'QUALITY_JOURNEY', id: journeyId, title: 'Review run permission' }],
        }
      : { content: 'Open a saved Journey chat and review its Run permission before allowing tests.' }
  }
  if (/^(?:start|create)\s+(?:(?:a|new)\s+)*(?:quality\s+)?journey(?:\s+.+)?[.!?]?$/i.test(content))
    return {
      content: 'Open the Journey brief to describe what you want to check. Appraise saves it for your review.',
      records: [
        { kind: 'QUALITY_JOURNEY', id: targetProjectId, title: 'Start a Quality Journey', destination: 'create' },
      ],
    }
  if (/^(?:show|check) (?:the )?(?:run|execution) (?:activity|status)[.!?]?$/i.test(content))
    return answerActivityRequest(targetProjectId, conversationId, context)
  const coverage = await coverageReply(prisma, targetProjectId, content)
  if (coverage) return coverage
  const feature = !context && featureResultsRequest(content)
  if (feature) {
    reportChatActivity('searching')
    return answerFeatureResults(targetProjectId, feature)
  }
  const report = parseConversationReportRequest(content)
  if (report) return answerReportRequest(targetProjectId, report)
  const attachedRun = context?.kind === 'TEST_CASE' && parseAttachedTestRun(content)
  if (context && attachedRun)
    return answerSavedTestRun(targetProjectId, { scope: 'test', name: context.id, ...attachedRun })
  switch (action?.id) {
    case 'GUIDANCE':
      return { content: action.content }
    case 'RECENT_FAILURES':
      return answerRecentFailures(targetProjectId)
    case 'EXPLAIN_FAILURE':
    case 'REVIEW_CHECK_RERUN':
    case 'RERUN_OUTCOME': {
      const reference = await resolveFailureReference({
        projectId: targetProjectId,
        conversationId,
        query: action.parameters.query,
        queryKind: action.parameters.queryKind,
        context,
        rerunSource: action.id === 'RERUN_OUTCOME',
      })
      if (reference.status === 'clarify')
        return action.id === 'EXPLAIN_FAILURE' && reference.failedRunIds
          ? answerRunFailures(targetProjectId, reference.failedRunIds)
          : reference.reply
      if (action.id === 'RERUN_OUTCOME') return answerRerunOutcome(targetProjectId, reference.runId)
      if (action.id === 'REVIEW_CHECK_RERUN') {
        const savedTests = await answerSavedTestRerun({ targetProjectId, conversationId }, reference.runId)
        if (savedTests) return savedTests
        return answerChatRerun(targetProjectId, reference.runId, reference.selected)
      }
      return answerRunFailure(targetProjectId, reference.runId, reference.selected)
    }
    case 'RUN_STATUS': {
      // “The run” is the one just discussed, or the newest one here.
      if (!action.parameters.query && (!context || context.kind === 'QUALITY_JOURNEY')) {
        const reference =
          conversationId &&
          (await resolveFailureReference({ projectId: targetProjectId, conversationId, query: '', context }))
        if (reference && reference.status === 'resolved')
          return answerRunStatus(targetProjectId, '', { kind: 'TEST_RUN', id: reference.runId })
        const journeyId =
          context?.id ??
          (conversationId ? await getLatestConversationJourney({ targetProjectId, conversationId }) : undefined)
        return answerNewestRun(targetProjectId, journeyId ?? undefined)
      }
      return answerRunStatus(targetProjectId, action.parameters.query, action.parameters.query ? undefined : context)
    }
    case 'RUN_SAVED_TESTS':
      // In a Journey's chat, “run my tests” means that Journey's tests.
      if (
        action.parameters.scope === 'all' &&
        (context?.kind === 'QUALITY_JOURNEY' ||
          (conversationId && (await getLatestConversationJourney({ targetProjectId, conversationId }))))
      )
        break
      return answerSavedTestRun(targetProjectId, action.parameters)
    case 'EXPORT_TESTS':
      return answerTestExport(targetProjectId, action.parameters.partial)
    case 'SAVED_SUITE_RUN': {
      const savedTests =
        !action.parameters.status &&
        (await answerSavedTestsElsewhere({ targetProjectId, conversationId }, action.parameters.environmentName))
      if (savedTests) return savedTests
      return answerSuiteRunRequest(
        targetProjectId,
        conversationId,
        action.parameters.environmentName,
        action.parameters.status,
      )
    }
    case 'COUNT_SCENARIOS': {
      reportChatActivity('counting')
      const count = await countSavedScenarios(targetProjectId)
      return {
        content: `This project has ${count} saved test scenario${count === 1 ? '' : 's'}.`,
        records: [{ kind: 'TEST_CASE', id: targetProjectId, destination: 'list', title: 'Open Test scenarios' }],
      }
    }
    case 'RUN_OUTCOMES':
      return answerProjectRunStats(targetProjectId)
    case 'SUITE_EDITOR':
      return answerSuiteCreation(targetProjectId, action.parameters.title)
    case 'HISTORICAL_RERUN':
      return answerHistoricalRerun(
        targetProjectId,
        action.parameters.query,
        action.parameters.query ? undefined : context,
      )
    case 'OPEN_COLLECTION': {
      const { kind } = action.parameters
      const title = 'Open ' + workspaceRecordPlural(kind)
      return {
        content: 'Open the workspace collection in this project context.',
        records: [{ kind, id: targetProjectId, destination: 'list', title }],
      }
    }
    case 'OPEN_CREATE_EDITOR': {
      const { kind } = action.parameters
      const title = 'Create ' + workspaceRecordLabel(kind).toLowerCase()
      return {
        content: 'Review the new record in the project editor. Choose Save there to create it.',
        records: [{ kind, id: targetProjectId, destination: 'create', title }],
      }
    }
    case 'LOOK_UP_ENTITY':
      return answerEntityLookup(targetProjectId, action.parameters)
    case 'FIND_RECORDS':
      return answerWorkspaceRequest(targetProjectId, action.parameters)
  }
  if (
    provider &&
    isTestDraftRequest(content) &&
    parseJourneyTestRequest(content) !== 'project' &&
    !(conversationId && (await getLatestConversationJourney({ targetProjectId, conversationId }))) &&
    (await isProviderConnected(targetProjectId, provider))
  )
    return undefined
  const localAnswer = (await answerAuthoringWorkspaceRequest(scope)) ?? (await answerProjectWorkspaceRequest(scope))
  if (localAnswer) return localAnswer
  if (!context && isExplicitJourneyRequest(content)) return { content: journeyTargetPrompt }
  const request = parseJourneyTestRequest(content, { preferProjectTools: Boolean(provider) })
  if (!request) return unsupportedWorkspaceCommand(content)
  if (typeof request === 'object') return answerWorkspaceRequest(targetProjectId, request)
  if (request === 'advice')
    return {
      content:
        'Start with the action a user takes and the result they should see. Cover one successful example, then one failure or boundary case. What outcome matters most here?',
    }
  if (request === 'project')
    return {
      content: 'Which project should own this check? Open its chat and send “Test” followed by the feature name.',
    }
  if (request === 'rerun-target')
    return { content: 'Which saved check should be rerun? Reply with “Rerun” and one check name.' }
  if (request === 'target') return { content: journeyTargetPrompt }
  if (request === 'rerun' && context && context.kind !== 'QUALITY_JOURNEY')
    return { content: 'Review the attached record to identify the run and scope to repeat.', records: [context] }
  const journeyId =
    context?.kind === 'QUALITY_JOURNEY'
      ? context.id
      : conversationId
        ? await getLatestConversationJourney({ targetProjectId, conversationId })
        : undefined
  if (request === 'rerun' || journeyId) {
    return journeyId
      ? {
          content:
            request === 'rerun'
              ? 'Open the saved Journey and review the rerun scope in its activity.'
              : 'Continue with the checks in this saved Journey.',
          records: [{ kind: 'QUALITY_JOURNEY', id: journeyId, title: 'Open saved Journey' }],
        }
      : {
          content:
            'Which saved check should be rerun? Open its Journey to review the previous run and choose the scenarios.',
        }
  }
  if (context)
    return {
      content:
        'Do you want to rerun the attached record or author a new check? For a new check, send the behavior to test without the attachment.',
    }
  return { content: journeyOfferPrompt, offerJourneyBrief: true }
}

export async function prepareChatJourney(input: unknown) {
  const parsed = z
    .object({
      projectId: qualityJourneyIdentifierSchema,
      conversationId: z.guid(),
      messageId: z.guid(),
    })
    .strict()
    .safeParse(input)
  if (!parsed.success) return { success: false as const, error: 'Reopen the saved chat to review this offer.' }
  const { projectId, conversationId, messageId } = parsed.data
  try {
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('This chat belongs to a different project.', 'CONFLICT')
    const turn = await appendConversationTurn({
      targetProjectId: project.id,
      conversationId,
      journeyOfferMessageId: messageId,
      idempotencyKey: 'chat-journey:' + messageId,
      content: 'Start a Journey',
      reply: { content: journeyTargetPrompt },
    })
    const draftId = turn.messages
      .find(message => message.role === 'APPRAISE')
      ?.records.find(record => record.kind === 'QUALITY_JOURNEY' && record.destination === 'create')?.journeyDraftId
    if (!draftId) throw new ServiceError('This offer has changed. Reload the chat.', 'CONFLICT')
    return { success: true as const, draftId }
  } catch (error) {
    const response =
      error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
    return { success: false as const, error: response.error ?? 'Could not prepare the brief. Refresh this chat.' }
  }
}

export async function submitConversationMessage(input: unknown) {
  const result = order.safeParse(input)
  if (!result.success)
    return {
      success: false as const,
      error: result.error.issues.some(issue => issue.path[0] === 'file')
        ? 'Attach a readable .txt, .md, or .json file up to 6 KB.'
        : 'Enter a message of 1–8,000 characters.',
    }
  const { projectId, conversationId, idempotencyKey, content, file, replySelection } = result.data
  const evidenceRequest = isJourneyEvidenceRequest(content)
  const switchProjectName = parseExactProjectSwitch(content)
  try {
    const project = await requireActiveProjectForMutation()
    if (project.id !== projectId) throw new ServiceError('This chat belongs to a different project.', 'CONFLICT')
    if (content.startsWith('/')) {
      const command = parseChatCommand(content)
      if (!command)
        throw new ServiceError('Unknown chat command. Try /scenarios, /report, /runs or /inventory.', 'VALIDATION', 400)
      if (
        file ||
        result.data.context ||
        result.data.analysisReview ||
        result.data.analysisQuestion ||
        result.data.scenarioReview ||
        result.data.collaborationReview ||
        result.data.runPermissionReview ||
        result.data.runStopReview
      )
        throw new ServiceError('Send the command without an attachment or review action.', 'VALIDATION', 400)
      const commandTurn = {
        targetProjectId: project.id,
        conversationId,
        idempotencyKey,
        content,
        ...(replySelection ? { replySelection } : {}),
      }
      const existingCommand = await replayConversationTurn(commandTurn)
      if (existingCommand) {
        return savedTurnResponse(existingCommand, false)
      }
      if (command.question) {
        if (!replySelection) throw new ServiceError('Select a provider to ask about this command.', 'VALIDATION', 400)
        const saved = await replyToPlainConversationMessage(commandTurn, replySelection)
        return savedTurnResponse(saved, false)
      }
      const lookup = await bindProjectChatTools(project.id).execute(command.tool, '{}')
      if (lookup.status !== 'ok' || lookup.requiresReview)
        throw new ServiceError('This project lookup is unavailable. Try again.', 'CONFLICT')
      const saved = await appendConversationTurn({
        ...commandTurn,
        reply: { content: lookup.result.text, records: [...lookup.result.records] },
      })
      revalidatePath('/conversations')
      revalidatePath(`/conversations/${saved.conversation.id}`)
      return savedTurnResponse(saved, false)
    }
    const previewCaseDeletion = Boolean(parseCaseDeletionRequest(content))
    if (isCaseDeletionRequest(content) && !previewCaseDeletion && !coverageRequest(content))
      throw new ServiceError(
        'Name the test scenarios in quotes, separated by commas, to review the exact set.',
        'VALIDATION',
        400,
      )
    const createExactEnvironment = parseExactEnvironmentCreate(content)
    if (isEnvironmentCreateRequest(content) && !createExactEnvironment)
      throw new ServiceError(
        'Enter one environment name and an HTTP(S) base URL without credentials, query, or fragment.',
        'VALIDATION',
        400,
      )
    const renameExactEnvironment = parseExactEnvironmentRename(content)
    if (isEnvironmentRenameRequest(content) && !renameExactEnvironment)
      throw new ServiceError('Quote the current environment name, its exact URL, and the new name.', 'VALIDATION', 400)
    const toolEnabledChat = Boolean(replySelection) && !result.data.context && !file && !isChatGptReviewMode()
    const workspaceAction = recognizeWorkspaceAction(content, { providerScenarioInventory: toolEnabledChat })
    const createExactSuite = workspaceAction?.id === 'CREATE_EXACT_SUITE' ? workspaceAction.parameters : undefined
    if (isSuiteCreateRequest(content) && !createExactSuite)
      throw new ServiceError(suiteRequestClarification(content), 'VALIDATION', 400)
    const createCaseFromTemplate = parseExactCaseFromTemplate(content)
    if (isCaseFromTemplateRequest(content) && !createCaseFromTemplate)
      throw new ServiceError('Quote one new test scenario title and one exact template name.', 'VALIDATION', 400)
    const addNamedCasesToSuite = parseNamedCasesSuiteAdd(content)
    if (isNamedCasesSuiteAddRequest(content) && !addNamedCasesToSuite)
      throw new ServiceError(
        'Name two to eight distinct test scenarios and one exact suite and module.',
        'VALIDATION',
        400,
      )
    if (isProjectSwitchRequest(content) && !switchProjectName)
      throw new ServiceError('Quote one exact registered project name to switch projects.', 'VALIDATION', 400)
    const analysisReview =
      isCheckoutOrderNumberRequest(content) || isAnalysisApprovalRequest(content)
        ? result.data.analysisReview
        : undefined
    const analysisQuestion = parseAnalysisAnswerReply(content) ? result.data.analysisQuestion : undefined
    const scenarioReview = isScenarioApprovalRequest(content) ? result.data.scenarioReview : undefined
    const collaborationRequest = parseConversationCollaborationRequest(content)
    const collaborationReview = collaborationRequest?.kind === 'DECIDE' ? result.data.collaborationReview : undefined
    const runPermissionReview = isRunPermissionApprovalRequest(content) ? result.data.runPermissionReview : undefined
    const runStopReview = isRunStopRequest(content) ? result.data.runStopReview : undefined
    if (file && (result.data.context?.kind !== 'QUALITY_JOURNEY' || !conversationId))
      throw new ServiceError('Attach this file from its Journey conversation.', 'VALIDATION', 400)
    if (file && (isRunPermissionApprovalRequest(content) || isRunStopRequest(content)))
      throw new ServiceError('Send the file separately from the run request.', 'VALIDATION', 400)
    if ((isRunStopRequest(content) || result.data.runStopReview) && !runStopReview)
      throw new ServiceError('Open the current run activity in this saved Journey chat.', 'CONFLICT')
    if (result.data.runPermissionReview && !runPermissionReview)
      throw new ServiceError('Use the exact Run permission action shown in this chat.', 'VALIDATION', 400)
    if (collaborationRequest && (!conversationId || (collaborationRequest.kind === 'DECIDE' && !collaborationReview)))
      throw new ServiceError('Open the exact collaboration operation in a saved chat to continue.', 'CONFLICT')
    if (isScenarioApprovalRequest(content) && !scenarioReview)
      throw new ServiceError('Open the current scenario review in this saved Journey chat to approve it.', 'CONFLICT')
    const turn = {
      targetProjectId: project.id,
      conversationId,
      idempotencyKey,
      content,
      ...(replySelection ? { replySelection } : {}),
      ...(file ? { file } : {}),
      analysisReview,
      analysisQuestion,
      scenarioReview,
      collaborationReview,
      runPermissionReview,
      ...(runStopReview ? { runStopReview } : {}),
    }
    const existing = await replayConversationTurn({ ...turn, context: result.data.context })
    if (existing) {
      return savedTurnResponse(existing, evidenceRequest)
    }
    const context = await verifyContext(project.id, result.data.context)
    // Scope and selection questions take precedence over legacy free-text mutation parsers.
    if (workspaceAction?.id === 'GUIDANCE') {
      const response = await appendConversationTurn({ ...turn, context, reply: { content: workspaceAction.content } })
      revalidatePath('/conversations')
      return savedTurnResponse(response, false)
    }
    if (
      switchProjectName &&
      (!conversationId ||
        context ||
        result.data.analysisReview ||
        result.data.analysisQuestion ||
        result.data.scenarioReview ||
        result.data.collaborationReview ||
        result.data.runPermissionReview ||
        result.data.runStopReview)
    )
      throw new ServiceError(
        'Switch projects from a saved chat without another action or attachment.',
        'VALIDATION',
        400,
      )
    if (switchProjectName && conversationId)
      await getProjectConversation({ targetProjectId: project.id, conversationId, limit: 1 })
    const switchProject = switchProjectName ? await resolveRegisteredTargetProjectByName(switchProjectName) : undefined
    if (runStopReview) {
      if (
        !conversationId ||
        analysisReview ||
        analysisQuestion ||
        scenarioReview ||
        collaborationReview ||
        runPermissionReview
      )
        throw new ServiceError('Open the current run activity in this saved Journey chat.', 'CONFLICT')
      const resultTurn = await stopConversationExecutionWithTurn({ ...turn, conversationId, context, runStopReview })
      revalidatePath('/conversations')
      revalidatePath(`/conversations/${conversationId}`)
      revalidatePath(`/quality-journeys/${runStopReview.journeyId}`)
      return savedTurnResponse(resultTurn, false)
    }
    if (runPermissionReview) {
      if (
        !conversationId ||
        (context && (context.kind !== 'QUALITY_JOURNEY' || context.id !== runPermissionReview.journeyId)) ||
        analysisReview ||
        analysisQuestion ||
        scenarioReview ||
        collaborationReview
      )
        throw new ServiceError('Review the exact Run permission in this saved Journey chat.', 'CONFLICT', 409)
      const resultTurn = await approveConversationExecutionWithTurn({
        ...turn,
        conversationId,
        context,
        ...runPermissionReview,
      })
      revalidatePath('/conversations')
      revalidatePath(`/conversations/${conversationId}`)
      revalidatePath(`/quality-journeys/${runPermissionReview.journeyId}`)
      return savedTurnResponse(resultTurn, false)
    }
    const renameAttachedCaseTo = parseAttachedCaseRename(content)
    const addAttachedCaseToSuite = parseAttachedCaseSuiteAdd(content)
    const renameExactSuite = parseExactSuiteRename(content)
    const renameExactTag = parseExactTagRename(content)
    const renameExactModule = parseExactModuleRename(content)
    const createExactLocatorGroup = parseExactLocatorGroupCreate(content)
    const renameExactLocatorGroup = parseExactLocatorGroupRename(content)
    const createRootModuleName = parseRootModuleCreate(content)
    const createExactTag = parseExactTagCreate(content)
    if (renameAttachedCaseTo !== undefined || addAttachedCaseToSuite !== undefined)
      requireRenameContext(context, result.data.context?.shownTitle)
    const hasLocalDecision =
      previewCaseDeletion ||
      switchProject !== undefined ||
      renameAttachedCaseTo !== undefined ||
      addAttachedCaseToSuite !== undefined ||
      addNamedCasesToSuite !== undefined ||
      renameExactSuite !== undefined ||
      renameExactTag !== undefined ||
      renameExactModule !== undefined ||
      createExactLocatorGroup !== undefined ||
      renameExactLocatorGroup !== undefined ||
      createRootModuleName !== undefined ||
      createExactTag !== undefined ||
      createExactEnvironment !== undefined ||
      renameExactEnvironment !== undefined ||
      createExactSuite !== undefined ||
      createCaseFromTemplate !== undefined ||
      analysisReview ||
      analysisQuestion ||
      scenarioReview ||
      collaborationReview
    const reply = switchProject
      ? {
          content: `Found the registered project “${switchProject.displayName}”. Open the linked project to continue.`,
          records: [{ kind: 'PROJECT' as const, id: switchProject.id, title: switchProject.displayName }],
        }
      : evidenceRequest
        ? await answerEvidenceRequest(project.id, conversationId, context)
        : collaborationRequest && collaborationRequest.kind !== 'DECIDE' && conversationId
          ? await answerCollaborationRequest(collaborationRequest, {
              targetProjectId: project.id,
              conversationId,
              idempotencyKey,
            })
          : hasLocalDecision
            ? undefined
            : isRerunApprovalRequest(content)
              ? await answerRerunApproval(project.id, conversationId, result.data.rerunReview)
              : await answerLocalWorkspaceRequest(
                  workspaceAction,
                  turn,
                  context,
                  toolEnabledChat ? replySelection?.provider : undefined,
                )
    if (
      replySelection &&
      !reply &&
      !hasLocalDecision &&
      !workspaceAction &&
      !context &&
      !file &&
      !collaborationRequest
    ) {
      const saved = await replyToPlainConversationMessage(turn, replySelection)
      return savedTurnResponse(saved, false)
    }
    if (
      result.data.journeyDiscussion &&
      conversationId &&
      context?.kind === 'QUALITY_JOURNEY' &&
      !reply &&
      !hasLocalDecision &&
      !file &&
      !replySelection &&
      !collaborationRequest
    ) {
      const saved = await replyToJourneyDiscussion({
        targetProjectId: project.id,
        conversationId,
        context,
        idempotencyKey,
        content,
      })
      revalidatePath(`/quality-journeys/${context.id}`)
      return savedTurnResponse(saved, false)
    }
    const resultTurn = await appendConversationTurn({
      ...turn,
      context,
      reply,
      ...(previewCaseDeletion ? { previewCaseDeletion: true } : {}),
      renameAttachedCaseTo,
      addAttachedCaseToSuite,
      addNamedCasesToSuite,
      renameExactSuite,
      renameExactTag,
      renameExactModule,
      createExactLocatorGroup,
      renameExactLocatorGroup,
      createRootModuleName,
      createExactTag,
      createExactEnvironment,
      renameExactEnvironment,
      createExactSuite,
      createCaseFromTemplate,
    })
    if (switchProject) {
      const selected = resultTurn.replayed
        ? null
        : await resolveRegisteredTargetProjectByName(switchProject.displayName).catch(error => {
            if (error instanceof ServiceError && ['NOT_FOUND', 'CONFLICT'].includes(error.code)) return null
            throw error
          })
      revalidatePath('/conversations')
      return {
        ...savedTurnResponse(resultTurn, false),
        ...(selected?.id === switchProject.id
          ? { destinationHref: `/conversations/new?${new URLSearchParams({ project: switchProject.id })}` }
          : !resultTurn.replayed
            ? { projectSwitchNotice: 'The project changed while saving. Open the project list to confirm your choice.' }
            : {}),
      }
    }
    if (reply?.records?.some(record => record.savedRun) && !resultTurn.replayed) {
      const answer = resultTurn.messages.find(message => message.role === 'APPRAISE')
      if (answer)
        await startReadingTestRun({
          targetProjectId: project.id,
          conversationId: resultTurn.conversation.id,
          messageId: answer.id,
        })
      revalidatePath('/test-runs')
    }
    const decision = resultTurn.collaborationDecision
    if (decision && decision.afterCommit !== 'NONE') {
      after(async () => {
        try {
          if (decision.afterCommit === 'CONTINUE_ACCEPTED')
            await continueAcceptedCollaborationOperation({ operationId: decision.operationId })
          else await cleanupRejectedDivergentCollaborationWorktree(decision.operationId)
        } catch {
          console.error('Collaboration continuation requires attention for the recorded operation.')
        }
      })
      revalidatePath('/collaboration')
    }
    const wake = resultTurn.analysisWake ?? resultTurn.scenarioWake
    if (wake) {
      scheduleAppManagedJourneyContinuation(wake)
      revalidatePath(`/quality-journeys/${wake.journeyId}`)
    }
    if (renameAttachedCaseTo !== undefined) revalidatePath('/test-cases')
    if (addAttachedCaseToSuite !== undefined) revalidatePath('/test-suites')
    if (addNamedCasesToSuite !== undefined) revalidatePath('/test-suites')
    if (renameExactSuite !== undefined) revalidatePath('/test-suites')
    if (renameExactTag !== undefined) revalidatePath('/tags')
    if (renameExactModule !== undefined) revalidatePath('/modules')
    if (createExactLocatorGroup !== undefined) revalidatePath('/locator-groups')
    if (renameExactLocatorGroup !== undefined) revalidatePath('/locator-groups')
    if (createRootModuleName !== undefined) revalidatePath('/modules')
    if (createExactTag !== undefined) revalidatePath('/tags')
    if (createExactEnvironment !== undefined) revalidatePath('/environments')
    if (renameExactEnvironment !== undefined) revalidatePath('/environments')
    if (createExactSuite !== undefined) revalidatePath('/test-suites')
    if (createCaseFromTemplate !== undefined) revalidatePath('/test-cases')
    revalidatePath('/conversations')
    return savedTurnResponse(resultTurn, evidenceRequest)
  } catch (error) {
    const response =
      error instanceof ServiceError ? serviceErrorToActionResponse(error) : unknownErrorToActionResponse(error)
    return { success: false as const, status: response.status, error: response.error ?? 'Couldn’t save your message.' }
  }
}

/** Recovery never calls Send, even if the provider did not acknowledge cancellation. */
export async function recoverSavedChat(input: unknown) {
  const parsed = z
    .object({
      projectId: qualityJourneyIdentifierSchema,
      conversationId: z.guid(),
      messageId: z.guid(),
    })
    .strict()
    .safeParse(input)
  if (!parsed.success) return false
  const { projectId, conversationId, messageId } = parsed.data
  const project = await requireActiveProjectForMutation()
  if (projectId !== project.id) return false
  return Boolean(await recoverChat(prisma, project.id, conversationId, messageId))
}
