'use client'

import { WorkspaceHistorySearch } from '@/components/navigation/workspace-history-search'
import { History, Check, Paperclip } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, type ReactNode } from 'react'

import { useHydrated } from '@/hooks/use-hydrated'
import { Button } from '@/components/ui/button'
import type { ChatReplySelection } from '@/lib/conversation/reply-selection'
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
import { JourneyTemplatePicker, type JourneyTemplateOption } from './journey-template-picker'
import { JourneyComposerSettings } from './journey-composer-settings'
import type { DraftSnapshot } from './quality-journey-create-form-shared'
import { useJourneyProviderChoices } from './use-journey-provider-choices'
import { useQualityJourneyCreateIntake } from './use-quality-journey-create-intake'

const emptyProviderChoices: JourneyProviderChoices = { readiness: {}, availableModels: {}, refreshing: false }

function DraftSaveStatus({
  saveConflict,
  saveStatus,
  onRetry,
  onSave,
  onSaveAsNewDraft,
  onDownloadEdits,
}: {
  saveConflict: boolean
  saveStatus: 'idle' | 'dirty' | 'saving' | 'saved' | 'failed'
  onRetry: () => void
  onSave: () => void
  onSaveAsNewDraft?: () => void
  onDownloadEdits?: () => void
}) {
  const message =
    saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'saved'
        ? 'Saved to this workspace'
        : saveStatus === 'dirty'
          ? 'Unsaved changes'
          : saveStatus === 'failed'
            ? saveConflict
              ? 'Your edits conflict with the saved brief.'
              : 'Couldn’t save your brief.'
            : 'Drafts save when you leave.'
  return (
    <div className={saveStatus === 'idle' ? 'sr-only' : 'flex min-w-0 flex-wrap items-center gap-x-2'}>
      <p className="flex items-center gap-1.5 text-xs leading-5 text-muted-foreground" role="status">
        {saveStatus === 'saved' ? <Check aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        {message}
      </p>
      {saveConflict ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => window.location.reload()} size="sm" type="button" variant="outline">
            {onDownloadEdits ? 'Discard my edits and reload' : 'Load saved version'}
          </Button>
          {onDownloadEdits && (
            <Button onClick={onDownloadEdits} size="sm" type="button" variant="outline">
              Download my edits
            </Button>
          )}
          {onSaveAsNewDraft && (
            <Button onClick={onSaveAsNewDraft} size="sm" type="button" variant="outline">
              Save my edits as a new draft
            </Button>
          )}
        </div>
      ) : saveStatus === 'failed' ? (
        <Button className="mt-3" onClick={onRetry} size="sm" type="button" variant="outline">
          Retry save
        </Button>
      ) : saveStatus === 'dirty' ? (
        <Button className="h-6 px-2 text-xs" onClick={onSave} size="sm" type="button" variant="ghost">
          Save draft
        </Button>
      ) : null}
    </div>
  )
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
  projectId,
  projectName,
  predecessorJourneyId,
  preferredProvider,
  defaultSelection,
  draft,
  recordContext,
  initialProviderChoices = emptyProviderChoices,
  providerScope,
  headerAction,
  conversationHref,
  templateOptions,
}: {
  projectId: string
  projectName?: string
  predecessorJourneyId?: string
  preferredProvider?: ManagedWorkerProvider
  defaultSelection?: ChatReplySelection
  draft?: DraftSnapshot
  recordContext?: JourneyRecordContext
  initialProviderChoices?: JourneyProviderChoices
  providerScope?: JourneyProviderChoiceScope
  headerAction?: ReactNode
  conversationHref?: string
  templateOptions?: JourneyTemplateOption[]
}) {
  const { push, refresh } = useRouter()
  const hydrated = useHydrated()
  const providerChoices =
    useJourneyProviderChoices(initialProviderChoices, providerScope ?? { targetProjectId: projectId }, {
      keepFresh: true,
    }) ?? initialProviderChoices
  const fileInput = useRef<HTMLInputElement>(null)
  const [templateVersionId, setTemplateVersionId] = useState<string>()
  const [readingFile, setReadingFile] = useState(false)
  const { actions, isPending, requirement, saveConflict, saveStatus, state, update, updateView } =
    useQualityJourneyCreateIntake({
      draft,
      predecessorJourneyId,
      conversationHref,
      preferredProvider,
      defaultSelection,
      projectId,
      push,
      refresh,
      recordContext,
    })
  const objectiveRef = useAutoResizeTextarea(state.objective, 144)
  const selectedReadiness = providerChoices.readiness[state.managedWorkerProvider]
  const selectedModels = providerChoices.availableModels[state.managedWorkerProvider]
  const knownModels = selectedModels ?? managedWorkerOptions[state.managedWorkerProvider]
  const savedModelMissing =
    Boolean(state.managedWorkerModel) && !knownModels.some(option => option.value === state.managedWorkerModel)
  const modelUnavailable = selectedModels !== undefined && savedModelMissing
  const modelOptions = [
    {
      value: 'default',
      label: defaultManagedWorkerModel[state.managedWorkerProvider]
        ? `Default (${defaultManagedWorkerModel[state.managedWorkerProvider]})`
        : 'Provider default',
    },
    ...knownModels,
    ...(savedModelMissing && state.managedWorkerModel
      ? [
          {
            value: state.managedWorkerModel,
            label: modelUnavailable ? `Unavailable (${state.managedWorkerModel})` : state.managedWorkerModel,
            disabled: modelUnavailable,
          },
        ]
      : []),
  ]
  if (draft?.status === 'ARCHIVED')
    return (
      <section className="app-surface p-6">
        <h1 className="text-lg font-semibold">This draft is archived</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Restore it to continue editing. Archived drafts are never deleted automatically.
        </p>
        <Button className="mt-4" disabled={isPending} onClick={actions.restore} type="button">
          Restore draft
        </Button>
      </section>
    )
  const editor = (
    <>
      <div className={saveStatus === 'idle' ? undefined : 'px-3 pb-1.5'}>
        <DraftSaveStatus
          onSave={() => void actions.enqueueSave()}
          onRetry={() => void actions.enqueueSave()}
          onDownloadEdits={conversationHref ? actions.downloadEdits : undefined}
          onSaveAsNewDraft={conversationHref ? undefined : actions.saveAsNewDraft}
          saveConflict={saveConflict}
          saveStatus={saveStatus}
        />
      </div>
      {projectName && (
        <p className="mb-1 break-words px-2 text-sm font-medium text-foreground">
          {projectName} · Quality Journey brief
        </p>
      )}
      <p className="mb-2 px-2 text-xs leading-5 text-muted-foreground" id="quality-journey-brief-help">
        Describe what should happen and any risks to check.
      </p>
      {state.managedWorkerProvider === 'CODEX' && (
        <p className="px-2 text-xs text-muted-foreground">
          Codex is available for Journeys. Conversational replies use ChatGPT, Claude Code, or Cursor.
        </p>
      )}
      <form
        className="journey-chat-surface journey-composer grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
        onSubmit={event => {
          event.preventDefault()
          actions.submit(templateVersionId)
        }}
      >
        <div className="space-y-2">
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
            onChange={event => update({ objective: event.target.value, error: null })}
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
              <Link
                aria-disabled={isPending || readingFile || saveConflict}
                className="app-focus font-medium underline underline-offset-2"
                href={selectedReadiness.settingsHref}
                onNavigate={event => {
                  event.preventDefault()
                  if (!isPending && !readingFile && !saveConflict)
                    actions.openProviderSetup(selectedReadiness.settingsHref)
                }}
              >
                {selectedReadiness.actionLabel}
              </Link>
            ) : null}
          </p>
        ) : null}
        {modelUnavailable ? (
          <p className="px-2 text-xs text-warning" role="status">
            The saved model is unavailable. Choose another model before starting.
          </p>
        ) : null}
        {state.error ? (
          <p className="text-sm text-destructive" role="alert">
            {state.error}
          </p>
        ) : null}
        <div className="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2 [&_.journey-composer-send:disabled]:border-border [&_.journey-composer-send:disabled]:bg-muted [&_.journey-composer-send:disabled]:text-muted-foreground [&_.journey-composer-send:disabled]:opacity-100">
          <Button
            aria-label="Attach a text file"
            disabled={isPending}
            onClick={() => fileInput.current?.click()}
            size="icon"
            title="Attach a text file (.txt, .md, or .json, up to 6 KB)"
            type="button"
            variant="ghost"
            className="-ml-1 mr-auto size-9 shrink-0 rounded-full border border-border bg-card p-0"
          >
            <Paperclip aria-hidden="true" className="size-4" />
          </Button>
          {templateOptions && (
            <JourneyTemplatePicker
              options={templateOptions}
              value={templateVersionId}
              onChange={setTemplateVersionId}
              disabled={isPending}
            />
          )}
          <div className="flex min-w-0 max-w-full items-center justify-end gap-1 sm:gap-2">
            <JourneyComposerSettings
              provider={state.managedWorkerProvider}
              model={state.managedWorkerModel ?? null}
              models={modelOptions}
              effort={state.managedWorkerEffort ?? null}
              disabled={isPending}
              onProviderChange={provider =>
                update({
                  managedWorkerProvider: provider,
                  managedWorkerModel: null,
                  managedWorkerEffort: null,
                  error: null,
                })
              }
              onModelChange={model => update({ managedWorkerModel: model, error: null })}
              onEffortChange={effort => update({ managedWorkerEffort: effort, error: null })}
            />
            <ComposerSendButton
              accessibleLabel="Start journey"
              label={isPending ? 'Starting…' : 'Start journey'}
              hasDraft={Boolean(requirement.objective)}
              disabled={
                !hydrated ||
                isPending ||
                readingFile ||
                saveConflict ||
                modelUnavailable ||
                !requirement.objective ||
                Boolean(selectedReadiness && !selectedReadiness.ready)
              }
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
    <div className="flex min-h-[calc(100dvh-5.5rem)] w-full max-w-4xl flex-col pb-3 lg:min-h-[calc(100dvh-2.5rem)]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <WorkspaceHistorySearch
          className="app-focus inline-flex min-h-8 w-fit items-center gap-2 rounded-md text-sm text-muted-foreground hover:text-foreground"
          projectId={projectId}
          defaultFilter={draft ? 'drafts' : 'journeys'}
          label="Journey history and drafts"
        >
          <History aria-hidden="true" className="size-4" /> History and drafts
        </WorkspaceHistorySearch>
        {headerAction}
      </div>
      <header className="flex min-h-40 flex-1 flex-col items-center justify-center gap-5 px-2 pb-10 pt-6 text-center">
        <div aria-hidden="true" className="relative h-11 w-[4.25rem] overflow-hidden">
          <Image
            src="/logo.svg"
            alt=""
            width={68}
            height={68}
            className="absolute top-1/2 -translate-y-1/2 opacity-85 [.light_&]:invert"
          />
        </div>
        <h1 className="text-[clamp(1.625rem,4vw,2.125rem)] font-semibold leading-tight tracking-tight">
          {draft ? 'Continue your Journey brief' : 'What would you like to check?'}
        </h1>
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
      {editor}
    </div>
  )
}
