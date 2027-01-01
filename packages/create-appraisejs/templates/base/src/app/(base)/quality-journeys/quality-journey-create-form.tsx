'use client'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'

import { useRegressionPlanning, JourneyRegressionReview } from './journey-regression-review'
import { useComposerDraft } from '@/components/navigation/composer-draft'
import { ComposerModeSwitch } from '@/components/navigation/composer-mode-switch'
import { WorkspaceHistorySearch } from '@/components/navigation/workspace-history-search'
import { AgentWorking } from '@/components/agent-activity/agent-activity'
import { History, Paperclip, Plus } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { DeclineChatOffer, ChatChoiceReceipt } from '../conversations/chat-choice'
import { useContext, useRef, useState, type ReactNode } from 'react'

import { useHydrated } from '@/hooks/use-hydrated'
import { AutonomyDial } from '@/components/quality-journey/autonomy-dial'
import { Button } from '@/components/ui/button'
import type { JourneyDefaultSelection } from '@/lib/workspace-defaults/defaults'
import { journeyBriefFormId } from '@/lib/conversation/typed-control'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { Label } from '@/components/ui/label'
import { ComposerSendButton } from '@/components/ui/composer-send-button'
import { useAutoResizeTextarea } from '@/components/ui/use-auto-resize-textarea'
import {
  defaultManagedWorkerModel,
  managedWorkerOptions,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { JourneyProviderChoiceScope, JourneyProviderChoices } from '@/lib/quality-journey/journey-provider-choices'
import { briefFileAccept, readBriefFile } from '@/lib/quality-journey/read-brief-file'
import {
  getBriefRecordContext,
  journeyRecordLabels,
  withBriefFileContext,
  withoutBriefFileContext,
  type JourneyRecordContext,
} from '@/lib/quality-journey/record-context'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { JourneyTemplatePicker, type JourneyTemplateOption } from './journey-template-picker'
import { JourneyComposerSettings, providerSetupHint } from './journey-composer-settings'
import type { DraftSnapshot } from './quality-journey-create-form-shared'
import { useJourneyProviderChoices } from './use-journey-provider-choices'
import { useQualityJourneyCreateIntake, type ChatJourneyOffer } from './use-quality-journey-create-intake'

const emptyProviderChoices: JourneyProviderChoices = { readiness: {}, availableModels: {}, refreshing: false }

function briefGuidance(objective: string) {
  if (/(?:^|[\s("“'])\/[a-z]/i.test(objective) && !/https?:\/\//i.test(objective)) {
    return 'To start on a specific page, include its full URL. A path alone starts exploration at the environment URL.'
  }
  return 'Describe what should happen and any risks to check.'
}

function BriefContext({ draft, recordContext }: { draft?: DraftSnapshot; recordContext?: JourneyRecordContext }) {
  const attachment = recordContext ?? getBriefRecordContext(draft?.requirement.context)
  if (attachment) {
    return (
      <p className="mx-1 flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-muted px-2 py-1 text-sm">
        <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="shrink-0 text-muted-foreground">{journeyRecordLabels[attachment.kind]}</span>
        <span className="min-w-0 truncate" title={attachment.title}>
          {attachment.title}
        </span>
      </p>
    )
  }
  if (!draft) return null
  const hasOtherDetails = Object.keys(draft.requirement).some(
    key => key !== 'objective' && key !== 'schemaVersion' && key !== 'context',
  )
  if (!withoutBriefFileContext(draft.requirement.context) && !hasOtherDetails) return null
  return <p className="px-2 text-xs text-muted-foreground">Details from your saved brief are retained.</p>
}

export function QualityJourneyCreateForm({
  chatOffer,
  projectId,
  projectName,
  projectSelector,
  predecessorJourneyId,
  preferredProvider,
  defaultSelection,
  savedModelDefault = false,
  defaultAutonomy,
  draft,
  recordContext,
  initialProviderChoices = emptyProviderChoices,
  providerScope,
  headerAction,
  conversationHref,
  templateOptions,
  environments = [],
  preferredEnvironmentId,
}: {
  chatOffer?: ChatJourneyOffer
  projectId: string
  projectName?: string
  projectSelector?: ReactNode
  predecessorJourneyId?: string
  preferredProvider?: ManagedWorkerProvider
  defaultSelection?: JourneyDefaultSelection
  savedModelDefault?: boolean
  defaultAutonomy?: JourneyAutonomy
  draft?: DraftSnapshot
  recordContext?: JourneyRecordContext
  initialProviderChoices?: JourneyProviderChoices
  providerScope?: JourneyProviderChoiceScope
  headerAction?: ReactNode
  conversationHref?: string
  templateOptions?: JourneyTemplateOption[]
  preferredEnvironmentId?: string
  environments?: { id: string; name: string; browserScope?: AnalysisBrowserGrant }[]
}) {
  const { push, replace, refresh } = useRouter()
  const hydrated = useHydrated()
  const decline = useContext(DeclineChatOffer)
  const [selectionExplicit, setSelectionExplicit] = useState(Boolean(preferredProvider))
  const [dismissed, setDismissed] = useState(false)
  const providerChoices =
    useJourneyProviderChoices(initialProviderChoices, providerScope ?? { targetProjectId: projectId }, {
      keepFresh: true,
    }) ?? initialProviderChoices
  const fileInput = useRef<HTMLInputElement>(null)
  const [templateVersionId, setTemplateVersionId] = useState<string>()
  const [readingFile, setReadingFile] = useState(false)
  const eligible = environments.filter(env => env.browserScope)
  const savedIds = draft?.requirement.environmentIds
  const savedEnvironment = savedIds?.length === 1 ? eligible.find(env => env.id === savedIds[0]) : undefined
  const preferredEnvironment = !draft ? eligible.find(env => env.id === preferredEnvironmentId) : undefined
  // Chat allocates version one before the user reviews the brief. Later revisions retain their chosen scope.
  const freshChatBrief = Boolean(conversationHref && draft?.version === 1)
  const chooseEnvironment =
    (eligible.length > 1 && (!savedEnvironment || freshChatBrief)) ||
    (eligible.length === 1 && !savedEnvironment && Boolean(savedIds?.length))
  const { actions, isPending, requirement, state, update, updateView } = useQualityJourneyCreateIntake({
    chatOffer,
    environmentId:
      savedEnvironment?.id ?? preferredEnvironment?.id ?? (!chooseEnvironment ? eligible[0]?.id : undefined),
    draft,
    predecessorJourneyId,
    conversationHref,
    preferredProvider,
    defaultSelection,
    defaultAutonomy,
    projectId,
    push: conversationHref ? replace : push,
    refresh,
    recordContext,
  })
  const objectiveRef = useAutoResizeTextarea(state.objective, 144)
  const newBrief = !draft && !conversationHref && !predecessorJourneyId && !recordContext && !chatOffer
  const keepBriefOpen = Boolean(state.objective.trim() || state.attachedFile)
  const selectedReadiness = providerChoices.readiness[state.managedWorkerProvider]
  const selectedModels = providerChoices.availableModels[state.managedWorkerProvider]
  const knownModels = selectedModels ?? managedWorkerOptions[state.managedWorkerProvider]
  useComposerDraft(
    projectId,
    newBrief ? 'Journey' : undefined,
    objectiveRef,
    {
      autonomy: state.autonomy,
      savedModelDefault,
      selectionExplicit,
      selection: {
        provider: state.managedWorkerProvider,
        model: state.managedWorkerModel ?? null,
        effort: state.managedWorkerEffort ?? undefined,
        defaultModel: defaultManagedWorkerModel[state.managedWorkerProvider] ?? selectedModels?.[0]?.value,
      },
    },
    ({ text, selection, autonomy, selectionExplicit }) => {
      setSelectionExplicit(selectionExplicit)
      update({
        objective: text,
        managedWorkerProvider: selection.provider,
        managedWorkerModel: selection.model,
        managedWorkerEffort: selection.effort ?? null,
        autonomy,
      })
    },
  )
  const savedModelMissing =
    Boolean(state.managedWorkerModel) && !knownModels.some(option => option.value === state.managedWorkerModel)
  const chatGpt = state.managedWorkerProvider === 'CHATGPT'
  const missingDefault =
    chatGpt &&
    selectedModels !== undefined &&
    !selectedModels.some(option => option.value === defaultManagedWorkerModel.CHATGPT)
  const modelUnavailable =
    selectedModels !== undefined && (savedModelMissing || (!state.managedWorkerModel && missingDefault))
  const unavailableSelection =
    savedModelDefault &&
    !selectionExplicit &&
    (modelUnavailable || selectedReadiness?.state === 'unavailable' || selectedReadiness?.state === 'install')
  const modelOptions = [
    {
      value: 'default',
      disabled: missingDefault,
      label: chatGpt
        ? 'Provider default'
        : defaultManagedWorkerModel[state.managedWorkerProvider]
          ? `Default (${defaultManagedWorkerModel[state.managedWorkerProvider]})`
          : 'Provider default',
    },
    ...knownModels,
    ...(!unavailableSelection && savedModelMissing && state.managedWorkerModel
      ? [
          {
            value: state.managedWorkerModel,
            label: modelUnavailable ? `Unavailable (${state.managedWorkerModel})` : state.managedWorkerModel,
            disabled: modelUnavailable,
          },
        ]
      : []),
  ]
  const selectedEnvironment = eligible.find(env => env.id === state.environmentId)
  const browserScope = selectedEnvironment?.browserScope
  const regression = useRegressionPlanning(
    projectId,
    requirement,
    hydrated && !dismissed && draft?.status !== 'ARCHIVED' && !state.routedHref,
    () => update({ error: null }),
  )
  const canStart =
    !regression.undecided &&
    Boolean(browserScope) &&
    hydrated &&
    !isPending &&
    !readingFile &&
    !modelUnavailable &&
    Boolean(requirement.objective) &&
    !(selectedReadiness && !selectedReadiness.ready)
  if (chatOffer && (dismissed || state.routedHref))
    return (
      <ChatChoiceReceipt
        question={chatOffer.question}
        primary="Start journey"
        selected={!!state.routedHref}
        href={state.routedHref}
      />
    )
  if (draft?.status === 'ARCHIVED')
    return (
      <section className="app-surface p-6">
        <h1 className="text-lg font-semibold">This draft is archived</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Restore it to continue editing. Archived drafts are never deleted automatically.
        </p>
        {state.error && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {state.error}
          </p>
        )}
        <Button className="mt-4" disabled={isPending} onClick={actions.restore} type="button">
          Restore draft
        </Button>
      </section>
    )
  const editor = (
    <>
      {conversationHref && (
        <>
          {projectName && (
            <p className="mb-1 break-words px-2 text-sm font-medium text-foreground">
              {projectName} · Quality Journey brief
            </p>
          )}
          {chatOffer ? (
            <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-3">
              <p id="quality-journey-brief-help" className="text-sm font-medium [overflow-wrap:anywhere]">
                {chatOffer.question}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isPending}
                onClick={decline ?? (() => setDismissed(true))}
              >
                Not now
              </Button>
            </div>
          ) : (
            <p className="mb-2 px-2 text-xs leading-5 text-muted-foreground" id="quality-journey-brief-help">
              {briefGuidance(state.objective)}
            </p>
          )}
        </>
      )}
      {state.managedWorkerProvider === 'CODEX' && (
        <p className="px-2 text-xs text-muted-foreground">
          Codex is available for Journeys. Conversational replies use ChatGPT, Claude Code, or Grok Build.
        </p>
      )}
      <JourneyRegressionReview review={regression} disabled={isPending} />
      <form
        id={journeyBriefFormId}
        className="journey-composer grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
        onSubmit={event => {
          event.preventDefault()
          if (canStart && browserScope)
            actions.submit({ ...browserScope, recheck: true }, templateVersionId, regression.prepare)
        }}
      >
        {isPending ? (
          <AgentWorking kind="layout">Saving your brief</AgentWorking>
        ) : !eligible.length ? (
          <p className="px-2 py-1 text-sm">
            Add an environment for browser exploration.{' '}
            <Link
              className="app-focus underline underline-offset-4"
              href={`/environments/create?project=${encodeURIComponent(projectId)}`}
            >
              Add environment
            </Link>
          </p>
        ) : null}
        {chooseEnvironment && (
          <fieldset className="space-y-2 px-2 py-1" disabled={isPending}>
            <legend className="text-sm font-medium">Which environment should we explore?</legend>
            <div className="flex flex-wrap gap-2">
              {eligible.map(env => (
                <label
                  key={env.id}
                  className="has-checked:border-primary/50 has-checked:bg-muted flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm motion-safe:transition-colors"
                >
                  <input
                    type="radio"
                    name="environment"
                    value={env.id}
                    required
                    checked={state.environmentId === env.id}
                    onChange={() => update({ environmentId: env.id, error: null })}
                  />
                  {env.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor="quality-journey-objective" className="sr-only">
            What do you want to validate?
          </Label>
          <textarea
            aria-describedby="quality-journey-brief-help"
            className="journey-composer-field"
            disabled={isPending}
            readOnly={!hydrated}
            autoFocus={!conversationHref && !draft}
            id="quality-journey-objective"
            maxLength={8000}
            enterKeyHint="send"
            onChange={event => update({ objective: event.target.value, error: null })}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (canStart) event.currentTarget.form?.requestSubmit()
            }}
            placeholder="Describe the behavior you want to check"
            ref={objectiveRef}
            rows={1}
            value={state.objective}
          />
          <BriefContext draft={draft} recordContext={recordContext} />
          {state.attachedFile ? (
            <div className="mx-1 flex max-w-full items-center gap-2 text-sm">
              <span className="flex min-w-0 items-center gap-1.5 rounded-lg bg-muted px-2 py-1">
                <Paperclip aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate" title={state.attachedFile.name}>
                  {state.attachedFile.name}
                </span>
              </span>
              <Button
                disabled={isPending}
                onClick={() => update({ attachedFile: null, error: null })}
                size="sm"
                type="button"
                variant="ghost"
              >
                Remove file
              </Button>
            </div>
          ) : null}
        </div>
        <input
          accept={briefFileAccept}
          aria-hidden="true"
          aria-label="Text file"
          className="sr-only"
          disabled={isPending}
          id="quality-journey-file"
          onChange={async event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            setReadingFile(true)
            try {
              const attachment = await readBriefFile(file)
              const sourceContext =
                draft?.requirement.context ?? (recordContext ? JSON.stringify(recordContext) : undefined)
              withBriefFileContext(withoutBriefFileContext(sourceContext), attachment)
              update({ attachedFile: attachment, error: null })
            } catch (error) {
              updateView({ error: error instanceof Error ? error.message : 'Unable to attach this file.' })
            } finally {
              setReadingFile(false)
            }
          }}
          ref={fileInput}
          tabIndex={-1}
          type="file"
        />
        {selectedReadiness && !selectedReadiness.ready ? (
          <p className="flex flex-wrap items-center gap-x-2 px-2 text-xs text-warning" role="status">
            {selectedReadiness.reason}
            {selectedReadiness.actionLabel ? (
              <>
                {keepBriefOpen && <span>Setup opens in a new tab. Return here to keep editing.</span>}
                <Link
                  aria-disabled={isPending || readingFile}
                  target={keepBriefOpen ? '_blank' : undefined}
                  rel={keepBriefOpen ? 'noopener noreferrer' : undefined}
                  onClick={event => {
                    if (isPending || readingFile) event.preventDefault()
                  }}
                  className="app-focus font-medium underline underline-offset-2"
                  href={selectedReadiness.settingsHref}
                >
                  {selectedReadiness.actionLabel}
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        {modelUnavailable ? (
          <p className="px-2 text-xs text-warning" role="status">
            {savedModelMissing
              ? 'The saved model is unavailable. Choose another model before starting.'
              : 'The default model is unavailable. Choose a listed ChatGPT model before starting.'}
          </p>
        ) : null}
        {state.error ? (
          <p className="text-sm text-destructive" role="alert">
            {state.error}
          </p>
        ) : null}
        <div className="flex min-w-0 items-center gap-1">
          <Button
            aria-label="Attach a text file"
            disabled={isPending}
            onClick={() => fileInput.current?.click()}
            size="icon"
            title="Attach a text file (.txt, .md, or .json, up to 6 KB)"
            type="button"
            variant="ghost"
            className="size-9 shrink-0 rounded-full text-foreground [&_svg]:size-5"
          >
            <Plus aria-hidden="true" />
          </Button>
          <AutonomyDial
            value={state.autonomy}
            onChange={autonomy => update({ autonomy, error: null })}
            disabled={isPending}
          />
          <div className="ml-auto flex min-w-0 items-center justify-end gap-1">
            {journeyStudioEnabled && templateOptions && (
              <JourneyTemplatePicker
                options={templateOptions}
                value={templateVersionId}
                onChange={setTemplateVersionId}
                disabled={isPending}
              />
            )}
            <JourneyComposerSettings
              unavailableProviders={Object.fromEntries(
                Object.values(providerChoices.readiness)
                  .filter(choice => !choice.ready)
                  .map(choice => [
                    choice.provider,
                    choice.state === 'sign_in' || choice.state === 'install'
                      ? providerSetupHint(choice.provider)
                      : (choice.reason ?? 'Provider unavailable'),
                  ]),
              )}
              loadingModels={providerChoices.refreshing && selectedModels === undefined && !knownModels.length}
              provider={state.managedWorkerProvider}
              unavailableSelection={unavailableSelection}
              model={state.managedWorkerModel ?? null}
              models={modelOptions}
              effort={unavailableSelection ? null : (state.managedWorkerEffort ?? null)}
              disabled={isPending}
              onProviderChange={provider => {
                setSelectionExplicit(true)
                update({
                  managedWorkerProvider: provider,
                  managedWorkerModel:
                    provider === 'CHATGPT' ? (providerChoices.availableModels.CHATGPT?.[0]?.value ?? null) : null,
                  managedWorkerEffort: null,
                  error: null,
                })
              }}
              onModelChange={model => {
                setSelectionExplicit(true)
                update({
                  managedWorkerModel: model,
                  ...(unavailableSelection && { managedWorkerEffort: null }),
                  error: null,
                })
              }}
              onEffortChange={effort => {
                setSelectionExplicit(true)
                update({ managedWorkerEffort: effort, error: null })
              }}
            />
            <ComposerSendButton
              className="rounded-full"
              accessibleLabel="Start journey"
              label={isPending ? 'Starting…' : 'Start journey'}
              hasDraft={Boolean(requirement.objective)}
              disabled={!canStart}
            />
          </div>
        </div>
      </form>
    </>
  )
  if (conversationHref)
    return (
      <section aria-label="Journey brief" className="w-full max-w-xl space-y-2">
        {editor}
      </section>
    )
  return (
    <div className="-mx-4 -mb-6 flex min-h-[calc(100dvh-4rem)] min-w-0 flex-col sm:-mx-6 lg:-my-5 lg:min-h-dvh">
      <div className="mx-auto flex w-full max-w-[50rem] flex-1 flex-col justify-end px-4 pb-4 pt-4 sm:px-6">
        {newBrief && <ComposerModeSwitch current="Journey" projectId={projectId} />}
        <header className="flex flex-col items-center gap-2 text-center">
          <div className="relative grid h-12 w-[4.25rem] place-items-center" aria-hidden="true">
            <Image
              src="/logo.svg"
              alt=""
              width={68}
              height={68}
              className="absolute [.light_&]:content-[url(/logo-light.svg)]"
            />
          </div>
          <h1 className="text-2xl">{draft ? 'Continue your Journey brief' : 'What would you like to check?'}</h1>
          {predecessorJourneyId ? (
            <p className="text-sm text-muted-foreground">
              Follow-up to{' '}
              <Link
                className="app-focus rounded-sm font-medium text-foreground underline underline-offset-4"
                href={`/quality-journeys/${encodeURIComponent(predecessorJourneyId)}?project=${encodeURIComponent(projectId)}`}
              >
                the previous Journey
              </Link>
            </p>
          ) : null}
        </header>
      </div>
      <div className="mx-auto w-full max-w-[50rem] flex-1 px-4 pt-2 sm:px-6">
        <div className="space-y-1.5">
          {editor}
          <p className="px-2 text-xs text-muted-foreground" id="quality-journey-brief-help">
            {briefGuidance(state.objective)}
          </p>
          <div className="flex min-w-0 items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
            {projectSelector ?? <p className="truncate">{projectName}</p>}
            <WorkspaceHistorySearch
              className="app-focus flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 hover:bg-muted hover:text-foreground"
              projectId={projectId}
              defaultFilter="journeys"
              label="Journey history"
            >
              <History aria-hidden="true" className="size-3.5" /> History
            </WorkspaceHistorySearch>
          </div>
          {headerAction}
        </div>
      </div>
    </div>
  )
}
