import { ProjectMemory } from '@/components/project-memory/project-memory'
import { ProjectCoverage } from '@/components/quality-journey/project-coverage'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'

import { requireActiveProject } from '@/lib/active-project'
import { latestRerunReview } from '@/lib/conversation/rerun-review'
import { runStopReviewSchema } from '@/lib/conversation/run-stop-review'
import { parseWorkspaceRequest } from '@/lib/conversation/workspace-request'
import type { RunPermissionReview } from '@/lib/conversation/workspace-request'
import { withProjectScope } from '@/lib/project-scope'
import { readConversationReviewDisplay } from '@/services/conversation/conversation-collaboration-review'
import {
  readConversationProviderState,
  type ConversationReadAttempt,
} from '@/services/conversation/conversation-read-service'
import { configuredMacCodexReadExecutable } from '@/services/conversation/codex-read-launcher'
import {
  getLatestConversationCollaborationOperation,
  getLatestConversationJourney,
  getProjectConversation,
  type ConversationMessage,
} from '@/services/conversation/conversation-service'
import {
  chatGptConnection,
  isChatGptConnectionSupported,
} from '@/services/provider-connection/chatgpt-connection-service'
import { getClaudeCodeConnection } from '@/services/provider-connection/claude-code-connection-service'
import { getCursorConnection } from '@/services/provider-connection/cursor-connection-service'
import { ServiceError } from '@/services/shared/errors'

import { readJourneyChatFocus } from '../../quality-journeys/[journeyId]/journey-chat-focus'
import { JourneyAgentMessages } from '../../quality-journeys/[journeyId]/journey-agent-messages'
import { JourneyStatusObservationProvider } from '../../quality-journeys/[journeyId]/journey-status-observation'
import { PinnedStage } from '../../quality-journeys/[journeyId]/stages/pinned-stage'
import { loadChatAttachment, type ContextParams } from '../chat-attachment'
import { ConversationComposer } from '../conversation-composer'
import { ConversationMessageItem } from '../conversation-message'
import { ChatLiveTurnProvider, ChatThreadHeader } from '../chat-live-turn'
import { ConversationViewport } from '../conversation-viewport'
import {
  ConversationProviderControls,
  ConversationReadStatus,
  VerifyWithProvider,
} from '../conversation-provider-controls'

import prisma from '@/config/db-config'
import { workspaceTitle } from '@/lib/conversation/workspace-title'

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>
  searchParams: Promise<ContextParams>
}): Promise<Metadata> {
  const { conversationId } = await params
  const { project } = await searchParams
  const scope = await requireActiveProject(project)
  const row = await prisma.projectConversation.findFirst({
    where: { id: conversationId, targetProjectId: scope.id },
    select: { title: true },
  })
  return { title: workspaceTitle(row?.title ?? '') }
}

const location = z.object({
  conversationId: z.guid(),
  before: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .transform(Number)
    .refine(Number.isSafeInteger)
    .optional(),
})

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>
  searchParams: Promise<ContextParams & { before?: string }>
}) {
  const [{ conversationId }, query] = await Promise.all([params, searchParams])
  const { project, before } = query
  const parsed = location.safeParse({ conversationId, before })
  if (!parsed.success) notFound()
  const scope = await requireActiveProject(project)
  const { conversation, messages, confirmedJourneyId } = await getProjectConversation({
    targetProjectId: scope.id,
    conversationId,
    beforeOrdinal: parsed.data.before,
  }).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  if (confirmedJourneyId && !query.kind && !query.record && !query.step) {
    const destination = withProjectScope('/quality-journeys/' + encodeURIComponent(confirmedJourneyId), scope.id)
    redirect(before ? destination + '&before=' + parsed.data.before : destination)
  }
  const providerScope = { projectId: scope.id, conversationId }
  const serverScope = { targetProjectId: scope.id, conversationId }
  const [context, readState, savedJourney, collaborationReview] = await Promise.all([
    loadChatAttachment(scope.id, query),
    readConversationProviderState(
      serverScope,
      messages.map(message => message.id),
    ),
    getLatestConversationJourney(serverScope),
    getLatestConversationCollaborationOperation(serverScope).then(id =>
      id ? readConversationReviewDisplay(scope.id, id) : null,
    ),
  ])
  const journeyId = context?.kind === 'QUALITY_JOURNEY' ? context.id : savedJourney
  const savedConversationId = journeyId === savedJourney ? conversation.id : undefined
  const journeyFocus = journeyId
    ? await readJourneyChatFocus({ projectId: scope.id, journeyId, savedConversationId })
    : null
  const runPermissionReview =
    journeyFocus && 'runPermissionReview' in journeyFocus
      ? (journeyFocus.runPermissionReview as RunPermissionReview)
      : undefined
  const runStopReview =
    journeyFocus && 'runStopReview' in journeyFocus
      ? runStopReviewSchema.safeParse(journeyFocus.runStopReview).data
      : undefined
  let nativeAvailable = false
  try {
    nativeAvailable = process.platform === 'darwin' && !!configuredMacCodexReadExecutable()
  } catch {
    // Invalid host configuration is presented as unavailable; the action also rejects it.
  }
  const profile =
    readState.readProvider === 'CHATGPT' && isChatGptConnectionSupported()
      ? await chatGptConnection.readLookupProfile()
      : undefined
  const claudeConnected = readState.readProvider === 'CLAUDE' && (await getClaudeCodeConnection()).state === 'connected'
  const cursorConnected = readState.readProvider === 'CURSOR' && (await getCursorConnection()).state === 'connected'
  const selectedEngine =
    readState.readProvider === 'CLAUDE'
      ? 'CLAUDE_CODE'
      : readState.readProvider === 'CURSOR'
        ? 'CURSOR_CLI'
        : readState.chatGptEngine
  const attempts = new Map(readState.attempts.map(attempt => [attempt.messageId, attempt]))
  const path = `/conversations/${conversation.id}`
  const first = messages[0]?.ordinal ?? 1
  const composer = (
    <ConversationComposer
      key={JSON.stringify([conversation.id, context])}
      conversationId={conversation.id}
      projectId={scope.id}
      initialContext={context}
      analysisReview={journeyFocus?.analysisReview}
      scenarioReview={journeyFocus?.scenarioReview}
      collaborationReview={collaborationReview?.review}
      collaborationSummary={
        collaborationReview ? { projectName: scope.displayName, labels: collaborationReview.labels } : undefined
      }
      analysisQuestion={journeyFocus?.analysisQuestion}
      runPermissionReview={runPermissionReview}
      runStopReview={runStopReview}
      rerunReview={before ? undefined : latestRerunReview(messages)}
      allowProviderReply={!journeyId && !context && !collaborationReview}
      initialReplySelection={conversation.replySelection}
      journeyAutonomy={
        journeyFocus?.observation.liveProgress && journeyFocus.observation.stage !== 'CLOSED'
          ? { journeyId: journeyFocus.observation.journeyId, autonomy: journeyFocus.observation.autonomy }
          : undefined
      }
    />
  )
  const chat = (
    <ChatLiveTurnProvider key={conversation.id}>
      <ConversationViewport
        savedPromptIds={messages.map(message => message.id)}
        label="Chat messages"
        followLatest={!before}
        journeyArtifacts={
          journeyFocus ? { journeyId: journeyFocus.observation.journeyId, projectId: scope.id } : undefined
        }
        header={
          <ChatThreadHeader
            provider={conversation.replySelection?.provider}
            title={conversation.title}
            projectName={scope.displayName}
          >
            <ProjectMemory context={providerScope} compact />
            <details className="max-w-[55%] shrink-0 text-xs open:max-h-[35dvh] open:space-y-2 open:overflow-y-auto open:px-1 open:pb-3">
              <summary className="app-focus cursor-pointer rounded-md py-1.5 text-muted-foreground hover:text-foreground">
                Lookup settings
              </summary>
              <ConversationProviderControls
                scope={providerScope}
                provider={readState.readProvider}
                engine={selectedEngine}
                nativeAvailable={nativeAvailable}
                profile={profile}
                claudeConnected={claudeConnected}
                cursorConnected={cursorConnected}
                blocked={readState.blocked}
              />
            </details>
          </ChatThreadHeader>
        }
        composer={collaborationReview ? null : composer}
      >
        <div className="flex flex-wrap items-start gap-3 text-sm text-selection">
          {first > 1 && (
            <Link
              className="app-focus rounded-lg hover:underline"
              href={withProjectScope(`${path}?before=${first}`, scope.id)}
            >
              Older messages
            </Link>
          )}
          {before && (
            <Link className="app-focus rounded-lg hover:underline" href={withProjectScope(path, scope.id)}>
              Latest messages
            </Link>
          )}
          <ol className="flex w-full min-w-0 flex-col gap-5 text-foreground" aria-label="Messages">
            {messages.map((message, index) => (
              <ConversationMessageItem
                key={message.id}
                message={message}
                replySelection={conversation.replySelection}
                activeOffer={
                  !before &&
                  !context &&
                  !journeyId &&
                  !collaborationReview &&
                  !conversation.hasJourneyDraft &&
                  index === messages.length - 1
                }
                nextStepRequest={
                  messages[index - 1]?.role === 'USER' &&
                  !messages[index - 1].context &&
                  messages[index - 1].ordinal === message.ordinal - 1
                    ? messages[index - 1].content
                    : undefined
                }
                projectId={scope.id}
                conversationPath={path}
                providerRead={
                  <MessageProviderRead
                    message={message}
                    scope={providerScope}
                    attempt={attempts.get(message.id)}
                    profile={profile}
                    engine={readState.readProvider === 'LOCAL' ? undefined : selectedEngine}
                    claudeConnected={claudeConnected}
                    cursorConnected={cursorConnected}
                    nativeAvailable={nativeAvailable}
                    blocked={!!readState.blocked}
                  />
                }
              />
            ))}
            {!before && savedConversationId && journeyFocus && <JourneyAgentMessages />}
          </ol>
        </div>
        {savedConversationId && journeyFocus?.observation.stage === 'AUTOMATION' && (
          <PinnedStage
            scope={{ targetProjectId: scope.id, journeyId: journeyFocus.observation.journeyId }}
            point="BEFORE_EXECUTION"
          />
        )}
        {!before && (
          <ProjectCoverage
            projectId={scope.id}
            journeyId={journeyFocus?.observation.journeyId}
            stage={journeyFocus?.observation.stage}
            reply={messages.at(-1)?.role === 'APPRAISE' ? messages.at(-1)?.content : undefined}
            question={messages.at(-2)?.content}
          />
        )}
        {journeyFocus?.card}
        {savedConversationId &&
          journeyFocus &&
          ['TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(journeyFocus.observation.stage) && (
            <PinnedStage
              scope={{
                targetProjectId: scope.id,
                journeyId: journeyFocus.observation.journeyId,
                executionCycleId: journeyFocus.observation.executionCycleId,
              }}
              point="AFTER_RESULTS"
            />
          )}
        {collaborationReview ? composer : null}
      </ConversationViewport>
    </ChatLiveTurnProvider>
  )
  return savedConversationId && journeyFocus ? (
    <JourneyStatusObservationProvider {...journeyFocus.observation} refreshChatSnapshot>
      {chat}
    </JourneyStatusObservationProvider>
  ) : (
    chat
  )
}

type MessageLookupProps = {
  message: ConversationMessage
  scope: { projectId: string; conversationId: string }
  profile?: { key: string; account?: string }
  engine?: 'RESPONSES' | 'CODEX' | 'CLAUDE_CODE' | 'CURSOR_CLI'
  claudeConnected: boolean
  cursorConnected: boolean
  nativeAvailable: boolean
  blocked: boolean
}

function MessageProviderRead({ attempt, ...request }: MessageLookupProps & { attempt?: ConversationReadAttempt }) {
  if (attempt) return <ConversationReadStatus scope={request.scope} attempt={attempt} selectedEngine={request.engine} />
  return <MessageLookupCandidate {...request} />
}

function MessageLookupCandidate({
  message,
  scope,
  profile,
  claudeConnected,
  cursorConnected,
  blocked,
  engine,
  nativeAvailable,
}: MessageLookupProps) {
  if (!engine) return null
  const query = eligibleWorkspaceRequest(message, engine, nativeAvailable)
  if (!query) return null
  return (
    <VerifyWithProvider
      scope={scope}
      messageId={message.id}
      query={query}
      profile={profile}
      claudeConnected={claudeConnected}
      cursorConnected={cursorConnected}
      engine={engine}
      blocked={blocked}
    />
  )
}

function eligibleWorkspaceRequest(
  message: ConversationMessage,
  engine: 'RESPONSES' | 'CODEX' | 'CLAUDE_CODE' | 'CURSOR_CLI',
  nativeAvailable: boolean,
) {
  if (message.role !== 'USER') return null
  if (engine === 'CODEX' && !nativeAvailable) return null
  return parseWorkspaceRequest(message.content)
}
