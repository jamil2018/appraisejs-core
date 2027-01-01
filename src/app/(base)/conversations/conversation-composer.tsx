'use client'

import { Paperclip, Plus, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type KeyboardEvent } from 'react'

import { resolveChatModels } from '@/lib/workspace-defaults/defaults'
import { prepareChatReplySelection } from '@/actions/conversation/chat-reply-catalog-actions'
import { recoverSavedChat, submitConversationMessage } from '@/actions/conversation/conversation-actions'
import { AgentWorking } from '@/components/agent-activity/agent-activity'
import { CollaborationReviewCard } from '@/components/collaboration/collaboration-review-card'
import { AutonomyDial } from '@/components/quality-journey/autonomy-dial'
import { Button } from '@/components/ui/button'
import { ComposerSendButton } from '@/components/ui/composer-send-button'
import { useComposerDraft, type ComposerModel } from '@/components/navigation/composer-draft'
import { useAutoResizeTextarea } from '@/components/ui/use-auto-resize-textarea'
import { useHydrated } from '@/hooks/use-hydrated'
import type { ChatAnalysisQuestion, ChatAnalysisReview } from '@/lib/conversation/analysis-review'
import { chatCommandSuggestions, parseChatCommand } from '@/lib/conversation/chat-commands'
import { chatGptModelLabel } from '@/lib/conversation/reply-selection-models'
import type { ChatContext } from '@/lib/conversation/chat-context'
import {
  chatReplyProviderNames,
  chatReplyProviderRoutes,
  chatReplySelectionSchema,
  resolveChatSelection,
  type ChatReplySelection,
} from '@/lib/conversation/reply-selection'
import { isRerunApprovalRequest, type RerunReview } from '@/lib/conversation/rerun-review'
import { typedControl } from '@/lib/conversation/typed-control'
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
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { AI_PROVIDERS_PATH, withProjectScope } from '@/lib/project-scope'
import { briefFileAccept, readBriefFile } from '@/lib/quality-journey/read-brief-file'
import type { BriefFile } from '@/lib/quality-journey/record-context'

import { defaultManagedWorkerModel, type ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'

import { saveChatActivities } from './chat-activity-log'
import type { CompletedChatActivity } from '@/services/conversation/chat-reply-progress'
import { streamChatSend, useChatLiveTurn } from './chat-live-turn'
import { ChatRoutingControls } from './chat-routing-controls'
import { useChatReplyCatalog } from './use-chat-reply-catalog'

import { JourneyComposerSettings } from '../quality-journeys/journey-composer-settings'
import { JourneyAutonomyControl } from '../quality-journeys/[journeyId]/journey-autonomy-control'
import { useJourneyStatusFreshness } from '../quality-journeys/[journeyId]/journey-status-observation'

type ReviewBinding = {
  analysisReview?: ChatAnalysisReview
  analysisQuestion?: ChatAnalysisQuestion
  scenarioReview?: ChatScenarioReview
  collaborationReview?: ConversationCollaborationReview
  runPermissionReview?: RunPermissionReview
  runStopReview?: RunStopReview
  rerunReview?: RerunReview
}

type JourneyComposer = {
  id: string
  open: () => Promise<{ success: true; conversationId: string } | { success: false; error: string }>
  answerChoices?: string[]
  unanswered?: string
  provider?: ChatReplySelection['provider']
  model?: string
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
  rerunReview,
  journey,
  allowProviderReply = false,
  providerSetupNeeded = false,
  collaborationSummary,
  initialReplySelection,
  savedModelDefault = false,
  useJourneyDefaults = initialReplySelection?.useJourneyDefaults,
  initialModels,
  defaultAutonomy,
  journeyAutonomy,
}: {
  projectId: string
  conversationId?: string
  initialContext?: ChatContext
  journey?: JourneyComposer
  allowProviderReply?: boolean
  providerSetupNeeded?: boolean
  collaborationSummary?: { projectName: string; labels: Record<string, string> }
  initialReplySelection?: ChatReplySelection
  savedModelDefault?: boolean
  useJourneyDefaults?: boolean
  initialModels?: { value: string }[]
  defaultAutonomy?: Exclude<JourneyAutonomy, 'FULL'>
  /** The open Journey this conversation controls. */
  journeyAutonomy?: { journeyId: string; autonomy: JourneyAutonomy }
} & ReviewBinding) {
  const { push, replace, refresh } = useRouter()
  const live = useChatLiveTurn()
  const setLiveTurn = live?.setTurn
  const hydrated = useHydrated()
  const [content, setContent] = useState('')
  const [attachmentRemoved, setAttachmentRemoved] = useState(false)
  const context = journey ? initialContext : attachmentRemoved ? undefined : initialContext
  const [attachedFile, setAttachedFile] = useState<BriefFile | null>(null)
  const [readingFile, setReadingFile] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  const [selectionExplicit, setSelectionExplicit] = useState(false)
  const [replySelection, setReplySelection] = useState<ChatReplySelection>(
    initialReplySelection ?? { provider: 'CHATGPT', model: defaultManagedWorkerModel.CHATGPT },
  )
  const [autonomy, setAutonomy] = useState<JourneyAutonomy>(initialReplySelection?.autonomy ?? defaultAutonomy ?? 'ASK')
  // Chat requires a concrete model. Retain Journey-only choices until a new model is picked.
  const [journeyModel, setJourneyModel] = useState<ComposerModel>()
  const [primaryOnly, setPrimaryOnly] = useState(false)
  const {
    catalog,
    observations,
    loading: loadingCatalog,
    onOpenChange,
    unavailableProviders,
  } = useChatReplyCatalog(projectId)
  const replyModels = catalog?.[replySelection.provider].models ?? []
  const needsSetup = catalog
    ? !loadingCatalog && !replyModels.length
    : providerSetupNeeded && replySelection.provider === (initialReplySelection?.provider ?? 'CHATGPT')
  const usingSavedModel = (savedModelDefault || useJourneyDefaults) && !selectionExplicit
  const observedModels =
    observations[replySelection.provider] ??
    (replySelection.provider === initialReplySelection?.provider ? initialModels : undefined)
  const effective = useMemo(() => resolveChatModels(replySelection, observedModels), [replySelection, observedModels])
  const missingPrimary = effective.missing === 'primary'
  const activeRouting = effective.selection?.routing
  const selectedLabel =
    replySelection.provider === 'CHATGPT' ? chatGptModelLabel(replySelection.model) : replySelection.model
  const [showProviderSetup, setShowProviderSetup] = useState(false)
  const inFlight = useRef(false)
  const replyAbort = useRef<AbortController | null>(null)
  const journeyConversationId = useRef(conversationId)
  const mounted = useRef(true)
  const retry = useRef<
    | ({
        receipt?: { conversationId: string; messageId: string }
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
    rerunReview,
  }
  const { newerVersionAvailable } = useJourneyStatusFreshness()
  const visibleContent = pending && live?.turn && live.turn.status !== 'interrupted' ? '' : content
  const messageRef = useAutoResizeTextarea(visibleContent, 144)
  useComposerDraft(
    projectId,
    !conversationId && !initialContext && allowProviderReply ? 'Chat' : undefined,
    messageRef,
    {
      autonomy,
      selectionExplicit,
      savedModelDefault,
      chatRouting: activeRouting && {
        provider: replySelection.provider,
        routing: activeRouting,
        primaryOnly,
      },
      selection: journeyModel ?? {
        provider: replySelection.provider,
        model: replySelection.model,
        effort: replySelection.effort,
      },
    },
    ({ text, selection, autonomy, chatRouting, selectionExplicit }) => {
      setSelectionExplicit(selectionExplicit)
      setContent(text)
      setAutonomy(autonomy)
      const next = chatReplySelectionSchema.safeParse({
        provider: selection.provider,
        model: selection.model ?? selection.defaultModel,
        effort: selection.effort,
      })
      const primary = next.success ? next.data : replySelection
      if (chatRouting?.provider === primary.provider && chatRouting.routing.secondaryModel !== primary.model) {
        setReplySelection({ ...primary, routing: chatRouting.routing })
        setPrimaryOnly(chatRouting.primaryOnly)
      } else if (next.success) setReplySelection(next.data)
      if (!next.success || !selection.model) setJourneyModel(selection)
    },
  )
  const hasDraft = Boolean(content.trim() || attachedFile)
  const canSendPlainReply = allowProviderReply && !context && !journey && !collaborationReview
  useEffect(() => {
    const selection = effective.selection
    if (!canSendPlainReply || usingSavedModel || selection?.provider !== 'CURSOR') return
    const timer = window.setTimeout(() => {
      void prepareChatReplySelection(projectId, selection).catch(() => {
        // Preparation is optional. Send always revalidates the account and model.
      })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [canSendPlainReply, projectId, effective.selection, usingSavedModel])
  const command = parseChatCommand(content)
  const commandPrefix = canSendPlainReply && /^\/[^\s]*$/.test(content) ? content.toLowerCase() : ''
  const [commandsOpen, setCommandsOpen] = useState<boolean | undefined>()
  const matchingCommands =
    canSendPlainReply && (!content || commandPrefix)
      ? chatCommandSuggestions.filter(item => item.command.startsWith(commandPrefix))
      : []
  const suggestedCommands = (commandsOpen ?? Boolean(commandPrefix)) ? matchingCommands : []
  function dismissCommands(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || !suggestedCommands.length) return
    event.preventDefault()
    event.stopPropagation()
    setCommandsOpen(false)
    messageRef.current?.focus()
  }
  const chatPath = withProjectScope(
    conversationId ? `/conversations/${conversationId}` : '/conversations/new',
    projectId,
  )
  const setupHref =
    AI_PROVIDERS_PATH +
    '?' +
    new URLSearchParams({
      project: projectId,
      provider: chatReplyProviderRoutes[replySelection.provider],
      returnTo: chatPath,
    })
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
    if (button?.getAttribute('name') === 'analysisAnswer') {
      const answer = button.getAttribute('value')?.trim()
      if (answer && analysisQuestion) submit('Answer: ' + answer, 'analysis')
      return
    }
    if (button?.getAttribute('name') === 'analysisIntent' && button.getAttribute('value') === 'approve')
      return submit(chatApprovalText, 'analysis')
    const message = content.trim() || (attachedFile ? 'See the attached file.' : '')
    if (!pressTypedControl(message)) submit(message, 'typed')
  }

  function pressTypedControl(message: string) {
    const control = inFlight.current || attachedFile ? undefined : typedControl(message)
    if (!control) return false
    control.press?.()
    setError(control.unavailable ?? '')
    if (control.press) {
      setContent('')
      draft.current = null
    }
    return true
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
    const bareCommand = parseChatCommand(submittedMessage)?.question === ''
    const plain = canSendPlainReply && source === 'typed' && !file
    if (plain && missingPrimary && !bareCommand) return
    const selected =
      plain && effective.selection
        ? {
            ...effective.selection,
            useJourneyDefaults: useJourneyDefaults && !selectionExplicit ? (true as const) : undefined,
            autonomy: autonomy === 'ASK' ? undefined : autonomy,
            ...(activeRouting && primaryOnly ? { routing: { ...activeRouting, primaryOnly: true } } : {}),
          }
        : undefined
    const request = JSON.stringify({ message: submittedMessage, attachment, source, file, selected })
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
    const rerun = isRerunApprovalRequest(submittedMessage) ? binding.rerunReview : undefined
    if ((source === 'analysis' && !review && !question) || (source === 'collaboration' && !collaboration)) return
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
      rerunReview: rerun,
    }
    retry.current = attempt
    inFlight.current = true
    setError('')
    setShowProviderSetup(false)

    const journeyDiscussion =
      journey &&
      source === 'typed' &&
      !file &&
      !review &&
      !question &&
      !scenarios &&
      !permission &&
      !stop &&
      !rerun &&
      !collaboration
    const stream = Boolean(setLiveTurn && ((!bareCommand && selected) || journeyDiscussion))
    const cancellation = stream ? new AbortController() : null
    replyAbort.current = cancellation
    if (stream && setLiveTurn)
      setLiveTurn({
        prompt: submittedMessage,
        status: 'sending',
        provider: chatReplyProviderNames[selected?.provider ?? journey?.provider ?? 'CURSOR'],
        providerId: selected?.provider ?? journey?.provider ?? 'CURSOR',
        model: selected ? resolveChatSelection(selected, submittedMessage).model : journey?.model,
        startedAt: Date.now(),
      })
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
        const input = {
          projectId,
          conversationId: journey ? journeyConversationId.current : conversationId,
          idempotencyKey: attempt.key,
          content: submittedMessage,
          ...(journeyDiscussion ? { journeyDiscussion: true as const } : {}),
          ...(selected ? { replySelection: selected } : {}),
          context: attachment,
          ...(file ? { file } : {}),
          analysisReview: attempt.analysisReview,
          analysisQuestion: attempt.analysisQuestion,
          scenarioReview: attempt.scenarioReview,
          collaborationReview: attempt.collaborationReview,
          runPermissionReview: attempt.runPermissionReview,
          ...(attempt.runStopReview ? { runStopReview: attempt.runStopReview } : {}),
          ...(attempt.rerunReview ? { rerunReview: attempt.rerunReview } : {}),
        }
        if (original?.receipt) {
          const { conversationId, messageId } = original.receipt
          if (!(await recoverSavedChat({ projectId, conversationId, messageId }))) throw new Error('Missing reply')
          retry.current = null
          setContent('')
          draft.current = null
          setLiveTurn?.(null)
          if (!journey) replace(withProjectScope('/conversations/' + conversationId, projectId))
          refresh()
          return
        }
        const completed: CompletedChatActivity[] = []
        let reply: { conversationId: string; messageId: string } | undefined
        const response = stream
          ? await streamChatSend(
              projectId,
              input,
              event => {
                if (event.kind === 'waiting' && event.conversationId && event.messageId && retry.current) {
                  if (!conversationId && mounted.current && window.location.pathname === '/conversations/new') {
                    window.history.replaceState(
                      null,
                      '',
                      withProjectScope('/conversations/' + event.conversationId, projectId),
                    )
                  }
                  reply = { conversationId: event.conversationId, messageId: event.messageId }
                  retry.current.receipt = reply
                }
                if (event.kind === 'completed') {
                  if (completed.length >= 32) completed.shift()
                  completed.push(event.stage)
                  const entries = [...completed]
                  if (reply) saveChatActivities(projectId, reply.conversationId, reply.messageId, entries)
                  setLiveTurn?.(turn =>
                    turn
                      ? { ...turn, completed: entries, status: turn.status === event.stage ? 'working' : turn.status }
                      : null,
                  )
                  return
                }
                setLiveTurn?.(turn => {
                  if (!turn) return turn
                  if (event.kind === 'preparing' || event.kind === 'activity') return { ...turn, status: event.stage }
                  if (event.kind === 'waiting') return { ...turn, status: 'waiting' }
                  if (event.kind === 'settled') {
                    return {
                      ...turn,
                      text: event.text,
                      source: event.failed ? turn.source : event.source,
                      status: event.failed ? 'interrupted' : undefined,
                    }
                  }
                  if (event.kind === 'tool_result')
                    return { ...turn, source: 'appraise', status: 'responding', text: event.text }
                  return { ...turn, status: 'responding', text: (turn.text ?? '') + event.text }
                })
              },
              cancellation?.signal,
            )
          : await submitConversationMessage(input)
        if (!response.success) {
          if (stream) setLiveTurn?.(null)
          if (
            'status' in response &&
            response.status === 409 &&
            (attempt.analysisReview ||
              attempt.analysisQuestion ||
              attempt.scenarioReview ||
              attempt.collaborationReview ||
              attempt.runPermissionReview ||
              attempt.runStopReview ||
              attempt.rerunReview)
          ) {
            retry.current = null
            refresh()
          }
          setError(response.error)
          setShowProviderSetup(
            !!selected &&
              /^(?:Connect ChatGPT|Check (?:ChatGPT|Claude Code|Grok Build)) in Integrations/.test(response.error),
          )
          return
        }
        if (stream && 'messageId' in response && typeof response.messageId === 'string') {
          const savedPromptId = response.messageId
          setLiveTurn?.(turn =>
            turn ? { ...turn, savedPromptId, status: turn.status === 'interrupted' ? turn.status : undefined } : null,
          )
        } else if (stream) {
          setLiveTurn?.(null)
        }
        retry.current = null
        if (selected && !bareCommand) setPrimaryOnly(false)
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
        if (stream) setLiveTurn?.(turn => (turn ? { ...turn, text: undefined, status: 'interrupted' } : null))
        setError(
          cancellation?.signal.aborted
            ? 'Reply stopped. Press Enter to recover the same message.'
            : 'The save could not be confirmed. Press Enter to recover the same message.',
        )
      } finally {
        replyAbort.current = null
        inFlight.current = false
      }
    })
  }

  const sendButton =
    pending && replyAbort.current ? (
      <Button
        type="button"
        variant="outline"
        aria-label="Stop reply"
        onClick={() => {
          replyAbort.current?.abort()
          messageRef.current?.focus()
        }}
      >
        Stop
      </Button>
    ) : (
      <ComposerSendButton
        className="size-9 rounded-full [&_span]:hidden"
        accessibleLabel={pending ? 'Saving…' : 'Send message'}
        label={pending ? 'Saving…' : 'Send'}
        hasDraft={hasDraft}
        disabled={
          !hydrated ||
          pending ||
          readingFile ||
          !hasDraft ||
          (canSendPlainReply && missingPrimary && command?.question !== '')
        }
      />
    )

  const errorMessage = error && (
    <p role="alert" className="px-2 text-sm text-destructive">
      {error}
    </p>
  )

  return (
    <div className="space-y-2">
      {collaborationReview && (
        <CollaborationReviewCard
          review={collaborationReview}
          summary={collaborationSummary}
          pending={pending}
          onDecision={decision => submit(collaborationDecisionText[decision], 'collaboration')}
        />
      )}
      {suggestedCommands.length > 0 && (
        <div
          role="group"
          onKeyDown={dismissCommands}
          aria-label="Chat commands"
          className="rounded-xl border border-border bg-card p-1.5"
        >
          {suggestedCommands.map(item => (
            <div key={item.command} className="flex items-center justify-between gap-2">
              <button
                className="app-focus min-w-0 flex-1 truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted"
                type="button"
                onClick={() => {
                  setCommandsOpen(false)
                  setContent(item.command)
                  messageRef.current?.focus()
                }}
              >
                <span className="font-medium">{item.command}</span>{' '}
                <span className="text-muted-foreground">{item.label}</span>
              </button>
              <button
                className="app-focus rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted"
                type="button"
                aria-label={`Ask agent about ${item.command}`}
                onClick={() => {
                  setCommandsOpen(false)
                  setContent(`${item.command} `)
                  messageRef.current?.focus()
                }}
              >
                Ask agent
              </button>
            </div>
          ))}
        </div>
      )}
      {journey?.unanswered && !content && !attachedFile && !pending && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Your last message was saved without a reply.</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setContent(journey.unanswered!)
              draft.current = currentReview
              messageRef.current?.focus()
            }}
          >
            Use last message
          </Button>
        </div>
      )}
      <form
        id={chatComposerFormId}
        onSubmit={send}
        className="journey-composer grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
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
          enterKeyHint={canSendPlainReply ? 'send' : undefined}
          rows={1}
          maxLength={8000}
          placeholder="Message the assistant"
          className="journey-composer-field"
          ref={messageRef}
          value={visibleContent}
          onChange={event => {
            const text = event.target.value
            draft.current = text.trim() ? (draft.current ?? currentReview) : null
            setCommandsOpen(undefined)
            setContent(text)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') return dismissCommands(event)
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          readOnly={!hydrated || pending}
        />
        {!canSendPlainReply && errorMessage}
        <div className="flex min-w-0 items-center justify-end gap-1">
          {canSendPlainReply && (
            <Button
              aria-label="Chat commands"
              aria-expanded={suggestedCommands.length > 0}
              className="size-9 shrink-0 rounded-full text-foreground [&_svg]:size-5"
              disabled={!hydrated || pending || !matchingCommands.length}
              onClick={() => {
                setCommandsOpen(!suggestedCommands.length)
                messageRef.current?.focus()
              }}
              size="icon"
              title="Chat commands"
              type="button"
              variant="ghost"
            >
              <Plus aria-hidden="true" />
            </Button>
          )}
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
                className="shrink-0 rounded-full text-foreground [&_svg]:size-5"
                disabled={!hydrated || pending || readingFile}
                onClick={() => fileInput.current?.click()}
                size="icon"
                title="Attach a text file (.txt, .md, .json)"
                type="button"
                variant="ghost"
              >
                <Plus aria-hidden="true" />
              </Button>
            </>
          )}
          {journeyAutonomy && <JourneyAutonomyControl {...journeyAutonomy} />}
          {canSendPlainReply && (
            <AutonomyDial
              value={autonomy}
              onChange={setAutonomy}
              disabled={!hydrated || pending}
              scope="This applies to Journeys you start from this chat. Chat replies never change your app."
            />
          )}
          {(canSendPlainReply || journey) && <div className="mr-auto" />}
          {canSendPlainReply && (
            <JourneyComposerSettings
              mode="chat"
              provider={replySelection.provider}
              loadingModels={loadingCatalog && !replyModels.length}
              unavailableProviders={unavailableProviders}
              models={
                missingPrimary || replyModels.some(option => option.value === replySelection.model)
                  ? replyModels
                  : [{ value: replySelection.model, label: selectedLabel, disabled: true }, ...replyModels]
              }
              model={missingPrimary ? null : replySelection.model}
              effort={missingPrimary ? null : (replySelection.effort ?? null)}
              unavailableSelection={missingPrimary}
              onEffortChange={effort => {
                if (missingPrimary) return
                setSelectionExplicit(true)
                setReplySelection(current => ({ ...current, effort: effort ?? undefined }))
                if (journeyModel?.provider === replySelection.provider)
                  setJourneyModel({ ...journeyModel, effort: effort ?? undefined })
              }}
              onProviderChange={(provider: ManagedWorkerProvider) => {
                if (provider !== 'CODEX') {
                  const options = catalog?.[provider].models ?? []
                  if (options[0]) {
                    setSelectionExplicit(true)
                    setJourneyModel(undefined)
                    setReplySelection({ provider, model: options[0].value })
                    setPrimaryOnly(false)
                  }
                }
              }}
              onModelChange={model => {
                const routing = activeRouting
                const validRouting =
                  routing && routing.secondaryModel !== model ? { routing: { ...routing, primaryOnly: undefined } } : {}
                const next = chatReplySelectionSchema.safeParse({
                  provider: replySelection.provider,
                  effort: missingPrimary ? undefined : replySelection.effort,
                  model,
                  ...validRouting,
                })
                if (next.success) {
                  setSelectionExplicit(true)
                  setJourneyModel(undefined)
                  setReplySelection(next.data)
                }
                setPrimaryOnly(false)
              }}
              chatSettings={
                !missingPrimary && (
                  <ChatRoutingControls
                    primaryModel={replySelection.model}
                    models={replyModels}
                    routing={activeRouting}
                    disabled={!hydrated || pending}
                    primaryOnly={primaryOnly}
                    onPrimaryOnlyChange={next => {
                      setSelectionExplicit(true)
                      setPrimaryOnly(next)
                    }}
                    onRoutingChange={routing => {
                      const next = chatReplySelectionSchema.safeParse({
                        provider: replySelection.provider,
                        model: replySelection.model,
                        effort: replySelection.effort,
                        ...(routing ? { routing } : {}),
                      })
                      if (next.success) {
                        setSelectionExplicit(true)
                        setReplySelection(next.data)
                      }
                    }}
                  />
                )
              }
              onOpenChange={onOpenChange}
              disabled={!hydrated || pending}
            />
          )}
          {sendButton}
        </div>
      </form>
      {canSendPlainReply && (
        <>
          {errorMessage}
          {effective.missing && (
            <p className="px-2 text-xs text-warning" role="status">
              {missingPrimary
                ? 'The selected provider or model is unavailable. Choose an available model for AI replies. Local commands still work.'
                : 'The secondary model is unavailable. Routing and delegation are off for this chat.'}
            </p>
          )}
          <p className="px-2 text-xs text-muted-foreground">
            {journeyModel && journeyModel.provider !== replySelection.provider && (
              <span role="status">
                The Journey model is unavailable in Chat. Chat uses {chatReplyProviderNames[replySelection.provider]}
                .{' '}
              </span>
            )}
            {needsSetup && !command
              ? 'Provider setup needed for AI replies. Local commands still work.'
              : command
                ? command.question
                  ? `${chatReplyProviderNames[replySelection.provider]} receives your question and a limited summary of this lookup.`
                  : 'Appraise runs this lookup locally. Add a question to share a limited summary with your selected agent.'
                : `${chatReplyProviderNames[replySelection.provider]} receives this message, recent turns with it in this chat, and any project data it looks up, including test steps, errors and logs. Known passwords and sign-in tokens are removed.`}{' '}
            Workspace changes and approvals are handled in Appraise.
            {(showProviderSetup || needsSetup) && (
              <a
                className="app-focus ml-2 rounded underline"
                href={setupHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open AI providers (new tab)
              </a>
            )}
          </p>
        </>
      )}
      {pending && !(live?.turn?.status && live.turn.status !== 'interrupted') && (
        <AgentWorking kind={journey ? 'layout' : 'write'}>
          {journey ? 'Waiting for the Journey assistant…' : 'Saving message…'}
        </AgentWorking>
      )}
    </div>
  )
}
