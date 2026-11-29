'use client'

import { ArrowLeft, ArrowUp, Check, ChevronDown, Paperclip, Plus } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useAutoResizeTextarea } from '@/components/ui/use-auto-resize-textarea'
import {
  defaultManagedWorkerModel,
  managedWorkerEfforts,
  managedWorkerOptions,
  managedWorkerProviderLabels,
  managedWorkerProviders,
  type ManagedWorkerEffort,
  type ManagedWorkerModel,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { JourneyProviderChoiceScope, JourneyProviderChoices } from '@/lib/quality-journey/journey-provider-choices'
import {
  getBriefRecordContext,
  journeyRecordLabels,
  withBriefFileContext,
  withoutBriefFileContext,
  type JourneyRecordContext,
} from '@/lib/quality-journey/record-context'
import type { DraftSnapshot } from './quality-journey-create-form-shared'
import { useJourneyProviderChoices } from './use-journey-provider-choices'
import { useQualityJourneyCreateIntake } from './use-quality-journey-create-intake'

const emptyProviderChoices: JourneyProviderChoices = { readiness: {}, availableModels: {}, refreshing: false }

async function readBriefFile(file: File) {
  if (!/\.(txt|md|json)$/i.test(file.name)) throw new Error('Choose a .txt, .md, or .json file.')
  if (!file.size || file.size > 6_000 || file.name.length > 128)
    throw new Error('Choose a text file under 6 KB with a short name.')
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('The selected file could not be read.'))
    reader.onabort = () => reject(new Error('The selected file could not be read.'))
    reader.readAsText(file, 'utf-8')
  })
  if (!content.trim() || content.length > 6_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(content))
    throw new Error('Choose a readable text file under 6 KB.')
  return { name: file.name, content }
}

const providerOptions = managedWorkerProviders.map(provider => ({
  value: provider,
  label: managedWorkerProviderLabels[provider],
}))
const effortOptions = [
  { value: 'default', label: 'Default' },
  ...managedWorkerEfforts.map(effort => ({ value: effort, label: effort.charAt(0).toUpperCase() + effort.slice(1) })),
]

function DraftSaveStatus({
  saveConflict,
  saveStatus,
  onRetry,
  onSave,
  onSaveAsNewDraft,
}: {
  saveConflict: boolean
  saveStatus: 'idle' | 'dirty' | 'saving' | 'saved' | 'failed'
  onRetry: () => void
  onSave: () => void
  onSaveAsNewDraft: () => void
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
              ? 'A newer version was saved.'
              : 'Couldn’t save your brief.'
            : 'Drafts save when you leave.'
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-xs leading-5 text-muted-foreground" role="status">
        {saveStatus === 'saved' ? <Check aria-hidden="true" className="size-3.5 shrink-0" /> : null}
        {message}
      </p>
      {saveConflict ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => window.location.reload()} size="sm" type="button" variant="outline">
            Load saved version
          </Button>
          <Button onClick={onSaveAsNewDraft} size="sm" type="button" variant="outline">
            Save my edits as a new draft
          </Button>
        </div>
      ) : saveStatus === 'failed' ? (
        <Button className="mt-3" onClick={onRetry} size="sm" type="button" variant="outline">
          Retry save
        </Button>
      ) : saveStatus === 'dirty' ? (
        <Button className="mt-1 h-6 px-2 text-xs" onClick={onSave} size="sm" type="button" variant="ghost">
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
  predecessorJourneyId,
  preferredProvider,
  draft,
  recordContext,
  initialProviderChoices = emptyProviderChoices,
  providerScope,
}: {
  projectId: string
  predecessorJourneyId?: string
  preferredProvider?: ManagedWorkerProvider
  draft?: DraftSnapshot
  recordContext?: JourneyRecordContext
  initialProviderChoices?: JourneyProviderChoices
  providerScope?: JourneyProviderChoiceScope
}) {
  const { push, refresh } = useRouter()
  const providerChoices =
    useJourneyProviderChoices(initialProviderChoices, providerScope ?? { targetProjectId: projectId }, {
      keepFresh: true,
    }) ?? initialProviderChoices
  const fileInput = useRef<HTMLInputElement>(null)
  const [readingFile, setReadingFile] = useState(false)
  const { actions, isPending, requirement, saveConflict, saveStatus, state, update, updateView } =
    useQualityJourneyCreateIntake({
      draft,
      predecessorJourneyId,
      preferredProvider,
      projectId,
      push,
      refresh,
      recordContext,
    })
  const objectiveRef = useAutoResizeTextarea(state.objective)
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
      <section className="rounded-xl border border-border bg-card p-6">
        <h1 className="text-lg font-semibold">This draft is archived</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Restore it to continue editing. Archived drafts are never deleted automatically.
        </p>
        <Button className="mt-4" disabled={isPending} onClick={actions.restore} type="button">
          Restore draft
        </Button>
      </section>
    )
  return (
    <div className="mx-auto max-w-3xl space-y-4 lg:pt-12">
      <header className="space-y-2">
        <Link
          className="app-focus inline-flex min-h-8 items-center gap-2 rounded-md text-sm text-muted-foreground hover:text-foreground"
          href={`/quality-journeys?project=${encodeURIComponent(projectId)}`}
        >
          <ArrowLeft aria-hidden="true" className="size-4" /> Quality Journeys
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {draft ? 'Continue your Journey brief' : 'What would you like to check?'}
        </h1>
        {!draft ? (
          <p className="text-sm text-muted-foreground">
            Describe what should happen. Appraise will suggest tests for you to review.
          </p>
        ) : null}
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
      <form
        className="space-y-2 rounded-[1.125rem] border border-border bg-card p-2 focus-within:border-input"
        onSubmit={event => {
          event.preventDefault()
          actions.submit()
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="quality-journey-objective" className="sr-only">
            What do you want to validate?
          </Label>
          <Textarea
            aria-describedby="quality-journey-brief-help"
            className="max-h-44 min-h-7 resize-none overflow-y-auto border-transparent bg-transparent px-2 py-1.5 text-sm leading-5 shadow-none focus-visible:outline-none"
            disabled={isPending}
            id="quality-journey-objective"
            maxLength={8000}
            onChange={event => update({ objective: event.target.value, error: null })}
            placeholder="Evaluate anything"
            ref={objectiveRef}
            rows={1}
            value={state.objective}
          />
          <p className="sr-only" id="quality-journey-brief-help">
            Include the expected behavior and any risks or constraints that matter.
          </p>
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
          accept=".txt,.md,.json,text/plain,text/markdown,application/json"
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
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1">
          <Button
            aria-label="Attach a text file"
            disabled={isPending}
            onClick={() => fileInput.current?.click()}
            size="icon"
            title="Attach a text file (.txt, .md, or .json, up to 6 KB)"
            type="button"
            variant="ghost"
            className="size-8 rounded-full border border-border p-0"
          >
            <Plus aria-hidden="true" className="size-4" />
          </Button>
          <Popover>
            <PopoverTrigger
              aria-label="Model and effort settings"
              className="app-focus inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs text-foreground transition-colors hover:bg-muted"
              disabled={isPending}
              type="button"
            >
              <span className="max-w-28 truncate">
                {modelOptions.find(option => option.value === (state.managedWorkerModel ?? 'default'))?.label}
              </span>
              {state.managedWorkerProvider !== 'CURSOR' ? (
                <span className="text-muted-foreground">{state.managedWorkerEffort ?? 'Default'}</span>
              ) : null}
              <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverContent align="end" side="top" className="w-72 p-3">
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="quality-journey-provider" className="text-xs text-muted-foreground">
                    Provider
                  </Label>
                  <Select
                    disabled={isPending}
                    items={providerOptions}
                    onValueChange={value =>
                      update({
                        managedWorkerProvider: value as ManagedWorkerProvider,
                        managedWorkerModel: null,
                        managedWorkerEffort: null,
                        error: null,
                      })
                    }
                    value={state.managedWorkerProvider}
                  >
                    <SelectTrigger id="quality-journey-provider" variant="quiet">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {providerOptions.map(option => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="quality-journey-model" className="text-xs text-muted-foreground">
                    Model
                  </Label>
                  <Select
                    disabled={isPending}
                    items={modelOptions}
                    onValueChange={value =>
                      update({
                        managedWorkerModel: value === 'default' ? null : (value as ManagedWorkerModel),
                        error: null,
                      })
                    }
                    value={state.managedWorkerModel ?? 'default'}
                  >
                    <SelectTrigger id="quality-journey-model" variant="quiet">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {modelOptions.map(option => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                {state.managedWorkerProvider !== 'CURSOR' ? (
                  <div className="space-y-1">
                    <Label htmlFor="quality-journey-effort" className="text-xs text-muted-foreground">
                      Effort
                    </Label>
                    <Select
                      disabled={isPending}
                      items={effortOptions}
                      onValueChange={value =>
                        update({
                          managedWorkerEffort: value === 'default' ? null : (value as ManagedWorkerEffort),
                          error: null,
                        })
                      }
                      value={state.managedWorkerEffort ?? 'default'}
                    >
                      <SelectTrigger id="quality-journey-effort" variant="quiet">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {effortOptions.map(option => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
          <DraftSaveStatus
            onSave={() => void actions.enqueueSave()}
            onRetry={() => void actions.enqueueSave()}
            onSaveAsNewDraft={actions.saveAsNewDraft}
            saveConflict={saveConflict}
            saveStatus={saveStatus}
          />
          <Button
            aria-label="Start journey"
            className="ml-auto h-8 gap-1 rounded-full px-2.5 text-xs"
            disabled={
              isPending ||
              readingFile ||
              saveConflict ||
              modelUnavailable ||
              !requirement.objective ||
              Boolean(selectedReadiness && !selectedReadiness.ready)
            }
            size="sm"
            type="submit"
          >
            <ArrowUp aria-hidden="true" className="size-4" />
            <span className="hidden sm:inline">{isPending ? 'Starting…' : 'Start journey'}</span>
          </Button>
        </div>
      </form>
    </div>
  )
}
