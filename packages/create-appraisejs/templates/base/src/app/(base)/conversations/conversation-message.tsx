import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { chatNextStep, creationQuestion } from '@/lib/conversation/chat-next-step'
import { SavedChatActivities } from './chat-activity-log'
import { ChatNextStep } from './chat-next-step'
import { ArrowUpRight, Paperclip } from 'lucide-react'
import Link from 'next/link'

import { journeyReferenceFromChat } from '@/lib/conversation/chat-context'
import {
  isStudioRecord,
  workspaceRecordHref,
  workspaceRecordLabel,
  type ConversationRecord,
} from '@/lib/conversation/workspace-records'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { withProjectScope } from '@/lib/project-scope'
import type { ConversationMessage } from '@/services/conversation/conversation-service'

import { ChatReplyMarkdown } from './chat-reply-markdown'
import { ChatHistoricalRerunCard } from './chat-historical-rerun-card'
import { ChatDraftedTests } from './chat-drafted-tests'
import { ChatTestPreview } from './chat-test-preview'
import { ChatSavedRunCard } from './chat-saved-run-card'
import { ChatExportDownload } from './chat-export-download'
import { ChatSuiteOffer } from './chat-suite-offer'
import { JourneyBriefOffer } from './journey-brief-offer'
import { CaseDeletionReviewCard } from './case-deletion-review-card'

import { ProviderLabel, UserMessage } from './chat-message-labels'
import { assistantMessageClass } from './conversation-message-styles'

type MessageRecordProps = {
  projectId: string
  conversationId: string
  conversationPath: string
  messageId: string
  record: ConversationRecord
  autonomy?: JourneyAutonomy
}

function chatRecordHref({ projectId, conversationId, messageId, record, conversationPath }: MessageRecordProps) {
  const recordHref = workspaceRecordHref(projectId, record, { conversationId, messageId })
  const href =
    record.kind === 'SETTINGS'
      ? `${recordHref}&${new URLSearchParams({ returnTo: withProjectScope(conversationPath, projectId) })}`
      : record.kind === 'LOCATOR' && record.destination === 'create'
        ? `${recordHref}&${new URLSearchParams({ fromChat: conversationId })}`
        : recordHref
  return href
}

function creationOffer({ record, projectId, conversationId, messageId, autonomy }: MessageRecordProps) {
  if (record.testDraft && record.kind === 'TEST_CASE' && record.id === projectId)
    return (
      <ChatDraftedTests
        draft={record.testDraft}
        projectId={projectId}
        conversationId={conversationId}
        messageId={messageId}
      />
    )
  if (record.kind === 'TEST_SUITE' && record.suitePrefill) {
    return <ChatSuiteOffer scope={{ targetProjectId: projectId, conversationId, messageId }} />
  }
  if (record.kind === 'QUALITY_JOURNEY' && record.journeyDraftId) {
    return (
      <JourneyBriefOffer
        projectId={projectId}
        conversationId={conversationId}
        draftId={record.journeyDraftId}
        autonomy={autonomy}
      />
    )
  }
  return null
}

function MessageRecord(props: MessageRecordProps) {
  if (props.record.destination === 'create') {
    const offer = creationOffer(props)
    if (offer) return offer
  }
  return <RecordLink {...props} />
}

function chatAttachment(record: ConversationRecord) {
  if (record.destination) return
  if (record.kind === 'TEST_CASE' || record.kind === 'TEST_RUN' || record.kind === 'REPORT')
    return journeyReferenceFromChat({ kind: record.kind, id: record.id })
}

function RecordLink({ projectId, conversationId, conversationPath, messageId, record }: MessageRecordProps) {
  // Replies saved while Studio was available can still point at it.
  if (!journeyStudioEnabled && isStudioRecord(record.kind)) return null
  const attachment = chatAttachment(record)
  const href = chatRecordHref({ projectId, record, conversationId, messageId, conversationPath })
  return (
    <div className="flex min-w-0 gap-1">
      <Link
        href={href}
        className="app-focus flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm hover:bg-muted"
      >
        <span className="shrink-0 text-xs text-muted-foreground">{workspaceRecordLabel(record.kind)}</span>
        <span className="min-w-0 flex-1 truncate" title={record.title}>
          {record.title}
        </span>
        <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      </Link>
      {attachment && (
        <Link
          href={withProjectScope(
            `${conversationPath}?${new URLSearchParams({ kind: attachment.kind, record: attachment.id, ...(record.reportStepId && { step: record.reportStepId }) })}`,
            projectId,
          )}
          title={
            record.kind === 'REPORT'
              ? 'Attach report'
              : record.kind === 'TEST_RUN'
                ? 'Attach run'
                : 'Attach test scenario'
          }
          aria-label={`Attach ${record.title}`}
          className="app-focus inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Paperclip aria-hidden="true" className="size-3.5" />
          Attach
        </Link>
      )}
    </div>
  )
}

function RecordCards({
  record,
  inJourney,
  ...scope
}: {
  record: ConversationMessage['records'][number]
  inJourney?: boolean
  projectId: string
  conversationId: string
  messageId: string
}) {
  return (
    <>
      {record.testPreview && <ChatTestPreview projectId={scope.projectId} testCaseId={record.id} />}
      {record.savedRun && <ChatSavedRunCard {...scope} record={record} savedRun={record.savedRun} />}
      {record.exportReview && <ChatExportDownload projectId={scope.projectId} review={record.exportReview} />}
      {record.kind === 'TEST_RUN' && record.historicalRerun && (
        <ChatHistoricalRerunCard
          {...scope}
          inJourney={inJourney}
          testRunId={record.id}
          binding={record.historicalRerun}
        />
      )}
    </>
  )
}

export function ConversationMessageItem({
  message,
  projectId,
  conversationPath,
  providerRead,
  nextStepRequest,
  activeOffer = false,
  replySelection,
  inJourney,
}: {
  message: ConversationMessage
  projectId: string
  conversationPath: string
  providerRead?: React.ReactNode
  nextStepRequest?: string
  activeOffer?: boolean
  /** Set on the Journey's own page, which shows its current run beside the chat. */
  inJourney?: boolean
  replySelection?: import('@/lib/conversation/reply-selection').ChatReplySelection
}) {
  const fromUser = message.role === 'USER'
  // Only relabel Appraise's saved provider header. Never rewrite a user's text or the reply body.
  const content = fromUser
    ? message.content
    : message.content.replace(
        /^Cursor (?=reply\n\n|reply pending\.|disconnected while sending\.|did not confirm a reply\.)/,
        'Grok Build ',
      )
  const reply =
    !fromUser && /^(ChatGPT|Claude Code|Grok Build) reply(?: · ([^\r\n]{1,540}))?\n\n([\s\S]+)$/.exec(content)
  const step =
    reply && nextStepRequest && !message.records.length && !message.caseDeletionReview
      ? chatNextStep(nextStepRequest)
      : undefined
  const record = message.records.length === 1 ? message.records[0] : undefined
  return (
    <li data-role={message.role} className="flex min-w-0 flex-col gap-2 data-[role=USER]:items-end">
      {!fromUser && !reply && <span className="sr-only">Appraise</span>}
      <div className="min-w-0 max-w-full space-y-2">
        {!fromUser && (
          <SavedChatActivities projectId={projectId} conversationId={message.conversationId} messageId={message.id} />
        )}
        {reply ? (
          <>
            <ProviderLabel
              model={reply[2]}
              provider={reply[1] === 'Grok Build' ? 'CURSOR' : reply[1] === 'Claude Code' ? 'CLAUDE_CODE' : 'CHATGPT'}
            />
            <ChatReplyMarkdown text={reply[3]} />
          </>
        ) : fromUser ? (
          <UserMessage text={content} />
        ) : (
          <p className={assistantMessageClass}>{content}</p>
        )}
        {step && (
          <ChatNextStep step={step} projectId={projectId} active={activeOffer} messageId={message.id}>
            {activeOffer && step.kind === 'QUALITY_JOURNEY' && (
              <JourneyBriefOffer
                projectId={projectId}
                conversationId={message.conversationId}
                autonomy={replySelection?.autonomy}
                offer={{
                  objective: step.objective,
                  question: step.question,
                  messageId: message.id,
                  selection: replySelection,
                }}
              />
            )}
          </ChatNextStep>
        )}
        {!fromUser &&
          record?.destination === 'create' &&
          !record.journeyDraftId &&
          !record.suitePrefill &&
          !record.testDraft && <p className="text-sm font-medium">{creationQuestion(record.kind)}</p>}
        {message.file && (
          <details className="rounded-xl border border-border bg-card text-sm">
            <summary className="app-focus flex cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <Paperclip aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate" title={message.file.name}>
                {message.file.name}
              </span>
              <span className="ml-auto shrink-0 text-xs">View file</span>
            </summary>
            <pre className="overflow-auto whitespace-pre-wrap break-words border-t border-border px-3 py-2 text-xs">
              {message.file.content}
            </pre>
          </details>
        )}
        {message.context && (
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Paperclip aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate" title={message.context.title}>
              {message.context.title}
            </span>
          </p>
        )}
        {message.records.length > 0 && (
          <ul aria-label="Matching project records" className="space-y-1">
            {message.records.map(record => (
              <li key={`${record.kind}:${record.id}:${record.reportStepId ?? ''}:${record.destination ?? ''}`}>
                <MessageRecord
                  record={record}
                  autonomy={replySelection?.autonomy}
                  projectId={projectId}
                  conversationId={message.conversationId}
                  conversationPath={conversationPath}
                  messageId={message.id}
                />
                {message.role === 'APPRAISE' && (
                  <RecordCards
                    record={record}
                    projectId={projectId}
                    conversationId={message.conversationId}
                    messageId={message.id}
                    inJourney={inJourney}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {message.role === 'APPRAISE' && message.caseDeletionReview && (
          <CaseDeletionReviewCard
            key={message.caseDeletionReview.hash}
            review={message.caseDeletionReview}
            projectId={projectId}
            conversationId={message.conversationId}
            messageId={message.id}
          />
        )}
      </div>
      {providerRead}
    </li>
  )
}
