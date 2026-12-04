'use client'

import { Paperclip, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react'

import { submitConversationMessage } from '@/actions/conversation/conversation-actions'
import { CollaborationReviewCard } from '@/components/collaboration/collaboration-review-card'
import { Button } from '@/components/ui/button'
import { ComposerSendButton } from '@/components/ui/composer-send-button'
import { useAutoResizeTextarea } from '@/components/ui/use-auto-resize-textarea'
import { useHydrated } from '@/hooks/use-hydrated'
import type { ChatAnalysisQuestion, ChatAnalysisReview } from '@/lib/conversation/analysis-review'
import type { ChatContext } from '@/lib/conversation/chat-context'
import { isRunStopRequest, type RunStopReview } from '@/lib/conversation/run-stop-review'
import {
  parseConversationCollaborationRequest,
  type ConversationCollaborationReview,
} from '@/lib/conversation/collaboration-review'
import { isScenarioApprovalRequest, type ChatScenarioReview } from '@/lib/conversation/scenario-review'
import { workspaceRecordLabel } from '@/lib/conversation/workspace-records'
import {
  chatApprovalText,
  chatComposerFormId,
  isAnalysisApprovalRequest,
  isCheckoutOrderNumberRequest,
  isProjectSwitchRequest,
  isRunPermissionApprovalRequest,
  parseAnalysisAnswerReply,
  type RunPermissionReview,
} from '@/lib/conversation/workspace-request'
import { withProjectScope } from '@/lib/project-scope'
import { briefFileAccept, readBriefFile } from '@/lib/quality-journey/read-brief-file'
import type { BriefFile } from '@/lib/quality-journey/record-context'

import { useJourneyStatusFreshness } from '../quality-journeys/[journeyId]/journey-status-observation'

type ReviewBinding = {
  analysisReview?: ChatAnalysisReview
  analysisQuestion?: ChatAnalysisQuestion
  scenarioReview?: ChatScenarioReview
  collaborationReview?: ConversationCollaborationReview
  runPermissionReview?: RunPermissionReview
  runStopReview?: RunStopReview
}

type JourneyComposer = {
  id: string
  open: () => Promise<{ success: true; conversationId: string } | { success: false; error: string }>
  answerChoices?: string[]
}

function answerFromSuggestion(message: string, choices: string[]) {
  const submitted = message.trim().toLocaleLowerCase()
  const choice = choices.find(option =>
    [option, `Use ${option}`, `Use the ${option}`].some(candidate => candidate.toLocaleLowerCase() === submitted),
  )
  return choice ? `Answer: ${choice}` : message
}

const collaborationDecisionText = {
  KEEP_LOCAL: 'Keep all local',
  USE_INCOMING: 'Use all incoming',
  ACCEPT: 'Accept proposal',
  REJECT: 'Reject proposal',
} as const

function AttachmentChip({
  label,
  name,
  disabled,
  onRemove,
}: {
  label?: string
  name: string
  disabled?: boolean
  onRemove: () => void
}) {
  return (
    <div className="mx-1 flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-muted py-1 pl-2 pr-1 text-sm">
      <Paperclip aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      {label && <span className="shrink-0 text-muted-foreground">{label}</span>}
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-6 shrink-0"
        aria-label="Remove attachment"
        disabled={disabled}
        onClick={onRemove}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

export function ConversationComposer({
  projectId,
  conversationId,
  initialContext,
  analysisReview,
  analysisQuestion,
  scenarioReview,
  collaborationReview,
  runPermissionReview,
  runStopReview,
  journey,
}: {
  projectId: string
  conversationId?: string
  initialContext?: ChatContext
  journey?: JourneyComposer
} & ReviewBinding) {
  const { push, replace, refresh } = useRouter()
  const hydrated = useHydrated()
  const [content, setContent] = useState('')
  const [attachmentRemoved, setAttachmentRemoved] = useState(false)
  const context = journey ? initialContext : attachmentRemoved ? undefined : initialContext
  const [attachedFile, setAttachedFile] = useState<BriefFile | null>(null)
  const [readingFile, setReadingFile] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  const inFlight = useRef(false)
  const journeyConversationId = useRef(conversationId)
  const mounted = useRef(true)
  const retry = useRef<
    | ({
        request: string
        key: string
      } & ReviewBinding)
    | null
  >(null)
  const draft = useRef<ReviewBinding | null>(null)
  const currentReview = {
    analysisReview,
    analysisQuestion,
    scenarioReview,
    collaborationReview,
    runPermissionReview,
    runStopReview,
  }
  const { newerVersionAvailable } = useJourneyStatusFreshness()
  const messageRef = useAutoResizeTextarea(content, 144)
  const hasDraft = Boolean(content.trim() || attachedFile)
  useEffect(() => {
    if (conversationId) journeyConversationId.current = conversationId
  }, [conversationId])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const button = (event.nativeEvent as SubmitEvent).submitter
    const approvesFromCard =
      button?.getAttribute('name') === 'analysisIntent' && button.getAttribute('value') === 'approve'
    const message = content.trim() || (attachedFile ? 'See the attached file.' : '')
    submit(approvesFromCard ? chatApprovalText : message, approvesFromCard ? 'analysis' : 'typed')
  }

  function submit(message: string, source: 'typed' | 'analysis' | 'collaboration') {
    if (inFlight.current || !message || (source === 'typed' && readingFile)) return
    const binding = source === 'typed' ? (draft.current ?? currentReview) : currentReview
    const submittedMessage =
      source === 'typed' && journey?.answerChoices?.length && binding.analysisQuestion
        ? answerFromSuggestion(message, journey.answerChoices)
        : message
    const switchOrigin = isProjectSwitchRequest(submittedMessage) ? window.location.href : undefined
    const attachment = context && {
      kind: context.kind,
      id: context.id,
      shownTitle: context.title,
      ...(context.reportStepId === undefined ? {} : { reportStepId: context.reportStepId }),
    }
    const file = source === 'typed' ? attachedFile : null
    const request = JSON.stringify({ message: submittedMessage, attachment, source, file })
    const original = retry.current?.request === request ? retry.current : null
    const review = isAnalysisApprovalRequest(submittedMessage)
      ? binding.analysisReview
      : isCheckoutOrderNumberRequest(submittedMessage)
        ? analysisReview
        : undefined
    const question = parseAnalysisAnswerReply(submittedMessage) ? binding.analysisQuestion : undefined
    const scenarios = isScenarioApprovalRequest(submittedMessage) ? binding.scenarioReview : undefined
    const collaboration =
      parseConversationCollaborationRequest(submittedMessage)?.kind === 'DECIDE'
        ? binding.collaborationReview
        : undefined
    const permission = isRunPermissionApprovalRequest(submittedMessage) ? binding.runPermissionReview : undefined
    const stop = isRunStopRequest(submittedMessage) ? binding.runStopReview : undefined
    if ((source === 'analysis' && !review) || (source === 'collaboration' && !collaboration)) return
    if (!original && (review || question || scenarios || permission || stop) && newerVersionAvailable) {
      setError('The Journey changed. Load the latest question or review before sending this request.')
      return
    }
    const attempt = original ?? {
      request,
      key: crypto.randomUUID(),
      analysisReview: review,
      analysisQuestion: question,
      scenarioReview: scenarios,
      collaborationReview: collaboration,
      runPermissionReview: permission,
      runStopReview: stop,
    }
    retry.current = attempt
    inFlight.current = true
    setError('')

    startTransition(async () => {
      try {
        if (journey && !journeyConversationId.current) {
          const opened = await journey.open()
          if (!opened.success) {
            setError(opened.error)
            return
          }
          journeyConversationId.current = opened.conversationId
        }
        const response = await submitConversationMessage({
          projectId,
          conversationId: journey ? journeyConversationId.current : conversationId,
          idempotencyKey: attempt.key,
          content: submittedMessage,
          context: attachment,
          ...(file ? { file } : {}),
          analysisReview: attempt.analysisReview,
          analysisQuestion: attempt.analysisQuestion,
          scenarioReview: attempt.scenarioReview,
          collaborationReview: attempt.collaborationReview,
          runPermissionReview: attempt.runPermissionReview,
          ...(attempt.runStopReview ? { runStopReview: attempt.runStopReview } : {}),
        })
        if (!response.success) {
          if (
            'status' in response &&
            response.status === 409 &&
            (attempt.analysisReview ||
              attempt.analysisQuestion ||
              attempt.scenarioReview ||
              attempt.collaborationReview ||
              attempt.runPermissionReview ||
              attempt.runStopReview)
          ) {
            retry.current = null
            refresh()
          }
          setError(response.error)
          return
        }
        retry.current = null
        if (source === 'typed') {
          if (switchOrigin && (!mounted.current || window.location.href !== switchOrigin)) return
          setContent('')
          setAttachedFile(null)
          draft.current = null
          if (!journey) setAttachmentRemoved(true)
          if (response.evidenceHref) {
            push(response.evidenceHref)
            return
          }
          if ('destinationHref' in response && typeof response.destinationHref === 'string') {
            push(response.destinationHref)
            return
          }
          if ('projectSwitchNotice' in response && typeof response.projectSwitchNotice === 'string')
            setError(response.projectSwitchNotice)
          if (journey) {
            refresh()
            return
          }
          replace(withProjectScope(`/conversations/${response.conversationId}`, projectId))
        }
        refresh()
      } catch {
        setError('The save could not be confirmed. Retry to recover the same message.')
      } finally {
        inFlight.current = false
      }
    })
  }

  return (
    <div className="space-y-2">
      {collaborationReview && (
        <CollaborationReviewCard
          review={collaborationReview}
          pending={pending}
          onDecision={decision => submit(collaborationDecisionText[decision], 'collaboration')}
        />
      )}
      <form
        id={chatComposerFormId}
        onSubmit={send}
        className="journey-chat-surface journey-composer grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
      >
        {context && !journey && (
          <AttachmentChip
            label={context.kind === 'QUALITY_JOURNEY' ? 'Quality Journey' : workspaceRecordLabel(context.kind)}
            name={context.title}
            onRemove={() => setAttachmentRemoved(true)}
          />
        )}
        {attachedFile && (
          <AttachmentChip
            name={attachedFile.name}
            disabled={!hydrated || pending || readingFile}
            onRemove={() => setAttachedFile(null)}
          />
        )}
        <label className="sr-only" htmlFor="conversation-message">
          Message the assistant
        </label>
        <textarea
          id="conversation-message"
          rows={1}
          maxLength={8000}
          placeholder="Message the assistant"
          className="journey-composer-field"
          ref={messageRef}
          value={content}
          onChange={event => {
            const text = event.target.value
            draft.current = text.trim() ? (draft.current ?? currentReview) : null
            setContent(text)
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          readOnly={!hydrated || pending}
        />
        {error && (
          <p role="alert" className="px-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-1">
          {journey && (
            <>
              <input
                accept={briefFileAccept}
                aria-label="Text file"
                hidden
                type="file"
                ref={fileInput}
                onChange={async event => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (!file) return
                  setReadingFile(true)
                  setError('')
                  try {
                    setAttachedFile(await readBriefFile(file))
                  } catch (error) {
                    setError(error instanceof Error ? error.message : 'Unable to attach this file.')
                  } finally {
                    setReadingFile(false)
                  }
                }}
              />
              <Button
                aria-label="Attach file"
                className="mr-auto"
                disabled={!hydrated || pending || readingFile}
                onClick={() => fileInput.current?.click()}
                size="icon"
                title="Attach a text file (.txt, .md, .json)"
                type="button"
                variant="ghost"
              >
                <Paperclip aria-hidden="true" />
              </Button>
            </>
          )}
          <ComposerSendButton
            accessibleLabel={pending ? 'Saving…' : 'Send message'}
            label={pending ? 'Saving…' : 'Send'}
            hasDraft={hasDraft}
            disabled={!hydrated || pending || readingFile || !hasDraft}
          />
        </div>
      </form>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {pending ? 'Saving message…' : ''}
      </p>
    </div>
  )
}
