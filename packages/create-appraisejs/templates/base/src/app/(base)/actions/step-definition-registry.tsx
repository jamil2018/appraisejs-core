'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { LayoutGrid, List, MoreHorizontal, Search, Trash2 } from 'lucide-react'

import {
  createStepDefinitionVersionDraftAction,
  deleteStepDefinitionDraftAction,
  deprecateStepDefinitionAction,
} from '@/actions/step-definition/step-definition-actions'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { withProjectScope } from '@/lib/project-scope'
import { cn } from '@/lib/utils'
import { toast } from '@/hooks/use-toast'
import type { ActionResponse } from '@/types/form/actionHandler'
import type { StepDefinitionDraftSummary, StepDefinitionOption } from '@/types/step-definition-option'

import { ActionSentence } from './action-sentence'

type DialogState =
  | { kind: 'version'; definition: StepDefinitionOption }
  | { kind: 'deprecate'; definition: StepDefinitionOption }
  | { kind: 'delete-draft'; draft: StepDefinitionDraftSummary }
  | null

const madeByYou = 'made-by-you'
const firstPage = 12
const nextPage = 24

const categoryLabel = (group: string) => group.charAt(0).toUpperCase() + group.slice(1)

function actionError(response: ActionResponse) {
  return response.error ?? response.message ?? 'The action request failed.'
}

function suggestedNextVersion(version: string) {
  const segments = version.split('.')
  const last = Number(segments.at(-1))
  if (!Number.isInteger(last)) return ''
  return [...segments.slice(0, -1), String(last + 1)].join('.')
}

function DraftCard({
  draft,
  onDelete,
  onResume,
}: {
  draft: StepDefinitionDraftSummary
  onDelete: () => void
  onResume: () => void
}) {
  return (
    <Card className="border-border bg-card shadow-none">
      <CardContent className="flex items-center justify-between gap-4 p-4">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold text-foreground">{draft.title}</h3>
          {draft.signature && <ActionSentence signature={draft.signature} className="mt-0.5 text-muted-foreground" />}
        </div>
        <div className="flex shrink-0 gap-1.5">
          <Button size="sm" variant="outline" aria-label={`Continue ${draft.title}`} onClick={onResume}>
            Continue
          </Button>
          <Button
            aria-label={`Delete draft ${draft.title}`}
            size="icon"
            variant="ghost"
            className="size-8 text-danger hover:bg-danger-surface hover:text-danger"
            onClick={onDelete}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function PublishedAction({
  compact,
  definition,
  onDeprecate,
  onVersion,
}: {
  compact: boolean
  definition: StepDefinitionOption
  onDeprecate: () => void
  onVersion: () => void
}) {
  const inputs = definition.inputs.length
  const keywords = definition.keywordCompatibility
  return (
    <article
      className={cn(
        'flex min-w-0 flex-col rounded-2xl border border-border bg-card',
        compact ? 'px-4 py-3' : 'gap-3 p-4',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 break-words text-[0.9375rem] font-semibold text-foreground first-letter:uppercase">
          {definition.title}
        </h3>
        <div className="-my-1 -mr-1.5 flex shrink-0 items-center gap-1.5">
          <Badge
            variant={definition.sourceOwned ? 'secondary' : 'outline'}
            className={definition.sourceOwned ? undefined : 'border-success-border bg-success-surface text-success'}
          >
            {definition.sourceOwned ? 'Built in' : `Version ${definition.reference.version}`}
          </Badge>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button aria-label={`Options for ${definition.title}`} size="icon" variant="ghost" className="size-8">
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={definition.sourceOwned} onClick={onVersion}>
                {definition.sourceOwned ? 'Built in, can’t change' : 'Make a new version'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={onDeprecate}>
                Retire
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {!compact && definition.description && (
        <p className="text-pretty text-sm leading-6 text-muted-foreground first-letter:uppercase">
          {definition.description.replace(/^Template step for /, '')}
        </p>
      )}
      <ActionSentence
        signature={definition.signature}
        inputNames={definition.inputs.map(input => input.name)}
        keyword={keywords.find(keyword => keyword !== 'And') ?? keywords[0]}
        className={compact ? undefined : 'rounded-xl border border-border bg-secondary/40 px-3 py-1.5'}
      />
      {!compact && (
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="secondary">
            {definition.sourceOwned ? categoryLabel(definition.groupId) : 'Made by you'}
          </Badge>
          <Badge variant="secondary">
            {inputs} input{inputs === 1 ? '' : 's'}
          </Badge>
        </div>
      )}
    </article>
  )
}

export function StepDefinitionRegistry({
  definitions,
  drafts,
  selected,
  projectId,
}: {
  definitions: StepDefinitionOption[]
  drafts: StepDefinitionDraftSummary[]
  selected?: StepDefinitionOption
  projectId?: string
}) {
  const { push, refresh } = useRouter()
  const [query, setQuery] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  const [group, setGroup] = useState('all')
  const [view, setView] = useState<'cards' | 'compact'>('cards')
  const [limit, setLimit] = useState(firstPage)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const filteredDefinitions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return definitions.filter(
      definition =>
        (group === 'all' ||
          (group === madeByYou
            ? !definition.sourceOwned
            : Boolean(definition.sourceOwned) && definition.groupId === group)) &&
        (!normalizedQuery ||
          [
            definition.reference.id,
            definition.reference.version,
            definition.title,
            definition.description,
            definition.signature,
            definition.groupId,
          ].some(candidate => candidate.toLowerCase().includes(normalizedQuery))),
    )
  }, [definitions, group, query])
  const groups = useMemo(
    () =>
      [
        ...new Set(definitions.filter(definition => definition.sourceOwned).map(definition => definition.groupId)),
      ].toSorted((left, right) => left.localeCompare(right)),
    [definitions],
  )

  const openVersionDialog = (definition: StepDefinitionOption) => {
    setValue(suggestedNextVersion(definition.reference.version))
    setDialog({ kind: 'version', definition })
  }
  const openDeprecationDialog = (definition: StepDefinitionOption) => {
    setValue('')
    setDialog({ kind: 'deprecate', definition })
  }
  const closeDialog = () => {
    if (!busy) setDialog(null)
  }
  const submitDialog = async () => {
    if (!dialog) return
    setBusy(true)
    try {
      if (dialog.kind === 'version') {
        const response = await createStepDefinitionVersionDraftAction({
          stepId: dialog.definition.reference.id,
          version: dialog.definition.reference.version,
          newVersion: value,
          expectedReferenceHash: dialog.definition.reference.definitionHash,
          ...(projectId ? { expectedProjectId: projectId } : {}),
        })
        if (!response.success) throw new Error(actionError(response))
        const draft = response.data as { id: string }
        toast({ title: 'New version started', description: `Version ${value} is ready to edit.` })
        const href = `/actions/drafts/${draft.id}`
        push(projectId ? withProjectScope(href, projectId) : href)
        return
      }
      if (dialog.kind === 'deprecate') {
        const response = await deprecateStepDefinitionAction({
          stepId: dialog.definition.reference.id,
          version: dialog.definition.reference.version,
          reason: value,
        })
        if (!response.success) throw new Error(actionError(response))
        toast({
          title: 'Action retired',
          description: `Tests that already use “${dialog.definition.title}” still work.`,
        })
      } else {
        const response = await deleteStepDefinitionDraftAction({
          draftId: dialog.draft.id,
          expectedRevision: dialog.draft.revision,
        })
        if (!response.success) throw new Error(actionError(response))
        toast({ title: 'Draft deleted', description: `${dialog.draft.title} was removed.` })
      }
      setDialog(null)
      refresh()
    } catch (error) {
      toast({
        title: 'Action not changed',
        description: error instanceof Error ? error.message : 'The request did not complete.',
        variant: 'destructive',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      {selected && (
        <section aria-labelledby="step-review-heading" className="space-y-3 rounded-lg border p-4">
          <h2 id="step-review-heading" tabIndex={-1} ref={heading} className="font-medium">
            Review this version
          </h2>
          <p>
            {selected.title} v{selected.reference.version}
          </p>
          <p className="break-all font-mono text-xs">
            {selected.reference.id} · {selected.reference.definitionHash}
          </p>
          <p className="break-words text-sm">{selected.description}</p>
          <ActionSentence signature={selected.signature} inputNames={selected.inputs.map(input => input.name)} />
          {selected.sourceOwned ? (
            <p className="text-sm">This action is built in and can’t be changed.</p>
          ) : (
            <Button type="button" onClick={() => openVersionDialog(selected)}>
              Make a new version
            </Button>
          )}
        </section>
      )}
      {drafts.length ? (
        <section aria-labelledby="step-definition-drafts-heading" className="space-y-3">
          <div>
            <h2 id="step-definition-drafts-heading" className="text-sm font-semibold text-foreground">
              Your drafts
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">Tests can’t use these until you publish them.</p>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {drafts.map(draft => (
              <DraftCard
                key={draft.id}
                draft={draft}
                onDelete={() => setDialog({ kind: 'delete-draft', draft })}
                onResume={() => push(`/actions/drafts/${draft.id}`)}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="ready-step-definitions-heading" className="space-y-4">
        <div>
          <h2 id="ready-step-definitions-heading" className="text-sm font-semibold text-foreground">
            Published
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            A published version never changes. Make a new version to change what it does.
          </p>
        </div>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_12rem] lg:flex-1">
            <Input
              type="search"
              value={query}
              onChange={event => {
                setQuery(event.target.value)
                setLimit(firstPage)
              }}
              placeholder="Search by name or sentence"
              aria-label="Search actions"
            />
            <div>
              <Label className="sr-only" htmlFor="step-definition-category">
                Category
              </Label>
              <Select
                items={{
                  all: 'All categories',
                  [madeByYou]: 'Made by you',
                  ...Object.fromEntries(groups.map(group => [group, categoryLabel(group)])),
                }}
                value={group}
                onValueChange={next => {
                  setGroup(next)
                  setLimit(firstPage)
                }}
              >
                <SelectTrigger id="step-definition-category" aria-label="Filter by category">
                  <SelectValue placeholder="All categories" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  <SelectItem value={madeByYou}>Made by you</SelectItem>
                  {groups.map(option => (
                    <SelectItem key={option} value={option}>
                      {categoryLabel(option)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div
            className="flex h-9 w-fit items-center rounded-full border border-border bg-accent p-1 shadow-none"
            role="group"
            aria-label="View"
          >
            <Button
              size="sm"
              variant="ghost"
              className={
                view === 'cards'
                  ? 'h-7 border border-selection-border bg-selection-surface px-3 text-xs text-selection shadow-none hover:bg-selection-surface'
                  : 'h-7 border border-transparent px-3 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground'
              }
              aria-pressed={view === 'cards'}
              onClick={() => setView('cards')}
            >
              <LayoutGrid aria-hidden="true" /> Cards
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={
                view === 'compact'
                  ? 'h-7 border border-selection-border bg-selection-surface px-3 text-xs text-selection shadow-none hover:bg-selection-surface'
                  : 'h-7 border border-transparent px-3 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground'
              }
              aria-pressed={view === 'compact'}
              onClick={() => setView('compact')}
            >
              <List aria-hidden="true" /> Compact
            </Button>
          </div>
        </div>
        <p className="text-sm text-muted-foreground" role="status">
          {filteredDefinitions.length < definitions.length && `${filteredDefinitions.length} of `}
          {definitions.length} action{definitions.length === 1 ? '' : 's'}
        </p>
        {filteredDefinitions.length === 0 ? (
          <CollectionEmpty title="No action matches that" description="Try another word or category." icon={<Search />}>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setQuery('')
                setGroup('all')
              }}
            >
              Clear filters
            </Button>
          </CollectionEmpty>
        ) : (
          <div className={view === 'cards' ? 'grid gap-3 lg:grid-cols-2' : 'space-y-2'}>
            {filteredDefinitions.slice(0, limit).map(definition => (
              <PublishedAction
                key={`${definition.reference.id}@${definition.reference.version}`}
                compact={view === 'compact'}
                definition={definition}
                onDeprecate={() => openDeprecationDialog(definition)}
                onVersion={() => openVersionDialog(definition)}
              />
            ))}
          </div>
        )}
        {filteredDefinitions.length > limit && (
          <div className="flex justify-center">
            <Button type="button" variant="outline" onClick={() => setLimit(current => current + nextPage)}>
              Show {Math.min(nextPage, filteredDefinitions.length - limit)} more
            </Button>
          </div>
        )}
      </section>

      <ManagementDialog
        busy={busy}
        dialog={dialog}
        onClose={closeDialog}
        onSubmit={submitDialog}
        onValueChange={setValue}
        value={value}
      />
    </div>
  )
}

function ManagementDialog({
  busy,
  dialog,
  onClose,
  onSubmit,
  onValueChange,
  value,
}: {
  busy: boolean
  dialog: DialogState
  onClose: () => void
  onSubmit: () => void
  onValueChange: (value: string) => void
  value: string
}) {
  if (!dialog) return null
  if (dialog.kind === 'version')
    return (
      <VersionDialog busy={busy} onClose={onClose} onSubmit={onSubmit} onValueChange={onValueChange} value={value} />
    )
  if (dialog.kind === 'deprecate')
    return (
      <DeprecationDialog
        busy={busy}
        onClose={onClose}
        onSubmit={onSubmit}
        onValueChange={onValueChange}
        value={value}
      />
    )
  return <DeleteDraftDialog busy={busy} onClose={onClose} onSubmit={onSubmit} />
}

type DialogActions = {
  busy: boolean
  onClose: () => void
  onSubmit: () => void
}

function VersionDialog({
  busy,
  onClose,
  onSubmit,
  onValueChange,
  value,
}: DialogActions & { onValueChange: (value: string) => void; value: string }) {
  return (
    <TextManagementDialog
      busy={busy}
      description="The published version stays as it is. You get a draft copy to edit."
      onClose={onClose}
      onSubmit={onSubmit}
      submitLabel="Make a new version"
      title="Make a new version"
      value={value}
    >
      <Label htmlFor="step-definition-version">New version</Label>
      <Input
        id="step-definition-version"
        placeholder="e.g. 2"
        value={value}
        onChange={event => onValueChange(event.target.value)}
      />
    </TextManagementDialog>
  )
}

function DeprecationDialog({
  busy,
  onClose,
  onSubmit,
  onValueChange,
  value,
}: DialogActions & { onValueChange: (value: string) => void; value: string }) {
  return (
    <TextManagementDialog
      busy={busy}
      description="Tests that already use it still work. It won’t be offered for new tests."
      onClose={onClose}
      onSubmit={onSubmit}
      submitLabel="Retire"
      title="Retire this action?"
      value={value}
      variant="destructive"
    >
      <Label htmlFor="step-definition-deprecation-reason">Reason</Label>
      <Textarea
        id="step-definition-deprecation-reason"
        placeholder="Why should new tests stop using it?"
        value={value}
        onChange={event => onValueChange(event.target.value)}
      />
    </TextManagementDialog>
  )
}

function TextManagementDialog({
  busy,
  children,
  description,
  onClose,
  onSubmit,
  submitLabel,
  title,
  value,
  variant = 'default',
}: DialogActions & {
  children: ReactNode
  description: string
  submitLabel: string
  title: string
  value: string
  variant?: 'default' | 'destructive'
}) {
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">{children}</div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant={variant} disabled={busy || !value.trim()} onClick={onSubmit}>
            {busy ? 'Working…' : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDraftDialog({ busy, onClose, onSubmit }: DialogActions) {
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this draft?</DialogTitle>
          <DialogDescription>
            This removes the draft and its code. Published versions are not affected.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={onSubmit}>
            {busy ? 'Working…' : 'Delete draft'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
