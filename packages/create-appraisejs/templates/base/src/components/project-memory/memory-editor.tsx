import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { canRecord } from '@/services/project-memory/types'
import type { Decision, Entry, Proposal, View } from '@/services/project-memory/types'
import { Choice, ScopeFields } from './memory-fields'

type Props = { view: View; proposal?: Proposal; busy: boolean; onSave: (decision: Decision) => void }
const empty: Proposal = {
  subject: '',
  property: '',
  value: '',
  kind: 'ASSERTION',
  route: '',
  environmentId: '',
  sourceId: '',
  predecessor: '',
}

function entryOption(entry: Entry) {
  return {
    value: entry.id,
    label: [entry.subject, entry.property, entry.value, entry.route].filter(Boolean).join(' · '),
  }
}

function draftSources(view: View, draft: Proposal, proposal?: Proposal) {
  const active = view.entries.filter(entry => entry.fresh && entry.status !== 'SUPERSEDED')
  const assertions = active.filter(entry => entry.kind === 'ASSERTION' && !entry.reviews && !entry.pendingReview)
  const artifacts = active.filter(entry => entry.kind !== 'ASSERTION' && entry.kind !== 'INFERENCE')
  const source = artifacts.find(entry => entry.id === draft.sourceId)
  const inferred = Boolean(source) || proposal?.kind === 'INFERENCE'
  const corrects = assertions.find(entry => entry.id === draft.predecessor)
  const wrongSource = corrects && Boolean(draft.sourceId) !== (corrects.sourceId !== corrects.id)
  return { artifacts, assertions, source, corrects, wrongSource, inferred }
}
type DraftSources = ReturnType<typeof draftSources>
type ChoicesProps = Omit<Props, 'onSave'> & {
  draft: Proposal
  sources: DraftSources
  patch: (changes: Partial<Proposal>) => void
}
function DraftChoices({ draft, view, proposal, busy, sources, patch }: ChoicesProps) {
  const { artifacts, assertions, inferred } = sources
  function pickSource(sourceId: string) {
    const entry = artifacts.find(item => item.id === sourceId)
    if (!entry) return patch({ sourceId })
    patch({ sourceId, kind: 'INFERENCE', predecessor: '', route: entry.route, environmentId: entry.environmentId })
  }
  function pickPredecessor(predecessor: string) {
    const entry = assertions.find(item => item.id === predecessor)
    if (!entry) return patch({ predecessor: '' })
    patch({
      predecessor,
      subject: entry.subject,
      property: entry.property,
      route: entry.route,
      environmentId: entry.environmentId,
    })
  }

  return (
    <>
      {proposal && (
        <p className="rounded-lg border border-warning-border bg-warning-surface p-3 text-warning">
          Review the proposed wording and source. Nothing has been saved.
        </p>
      )}
      <Choice
        label="Source"
        value={draft.sourceId}
        disabled={busy || Boolean(proposal?.sourceId)}
        onChange={pickSource}
        options={[
          { value: '', label: proposal ? 'Your question' : 'Manual entry' },
          ...view.messages.map(message => ({ value: message.id, label: 'Chat · ' + message.text })),
          ...artifacts.map(entryOption),
        ]}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice
          label="Kind"
          value={draft.kind}
          disabled={busy || inferred}
          options={[
            { value: 'ASSERTION', label: 'Assertion' },
            { value: 'INFERENCE', label: 'Inference' },
          ]}
          onChange={kind => patch({ kind: kind === 'INFERENCE' ? 'INFERENCE' : 'ASSERTION', predecessor: '' })}
        />
        <Choice
          label="Corrects"
          value={draft.predecessor}
          disabled={busy || draft.kind !== 'ASSERTION'}
          onChange={pickPredecessor}
          options={[{ value: '', label: 'New entry' }, ...assertions.map(entryOption)]}
        />
      </div>
    </>
  )
}

function CorrectionNotice({
  corrects,
  wrongSource,
  sourceId,
}: Pick<DraftSources, 'corrects' | 'wrongSource'> & { sourceId: string }) {
  return (
    <>
      {corrects && (
        <p className="text-xs text-warning">
          This replaces “{corrects.value}” in the same scope. The previous entry remains in history.
        </p>
      )}
      {wrongSource && (
        <p className="text-xs text-warning" role="alert">
          {sourceId
            ? 'Choose Manual entry to correct a manual assertion.'
            : 'Choose a Chat message to correct a Chat assertion.'}
        </p>
      )}
    </>
  )
}

type SaveProps = {
  draft: Proposal
  sources: DraftSources
  disabled: boolean
  save: (confirm: boolean) => void
}
function SaveDecision({ draft, sources, disabled, save }: SaveProps) {
  const { corrects, inferred } = sources
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {draft.kind === 'INFERENCE'
          ? 'Inferences always need verification.'
          : 'Confirmation records your assertion locally. Journey approval is separate.'}{' '}
        Leave out secrets and personal information.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant={draft.kind === 'ASSERTION' ? 'outline' : 'default'}
          disabled={disabled || corrects?.mode === 'DIRECT'}
          onClick={() => save(false)}
        >
          Save provisional
        </Button>
        {draft.kind === 'ASSERTION' && !inferred && (
          <Button type="button" disabled={disabled} onClick={() => save(true)}>
            Confirm assertion
          </Button>
        )}
      </div>
    </>
  )
}

export function MemoryEditor({ view, proposal, busy, onSave }: Props) {
  const [draft, setDraft] = useState<Proposal>(proposal ?? empty)
  const sources = draftSources(view, draft, proposal)
  const { source, corrects, wrongSource } = sources
  const valid =
    !wrongSource &&
    canRecord(view, Boolean(corrects)) &&
    Boolean(draft.value.trim() && draft.property.trim() && draft.subject.trim())
  const locked = busy || Boolean(corrects)

  function patch(fields: Partial<Proposal>) {
    setDraft({ ...draft, ...fields })
  }

  function save(confirm: boolean) {
    onSave({ ...draft, confirm, binding: view.binding })
  }

  return (
    <div className="space-y-3">
      <DraftChoices draft={draft} view={view} proposal={proposal} busy={busy} sources={sources} patch={patch} />
      <CorrectionNotice corrects={corrects} wrongSource={wrongSource} sourceId={draft.sourceId} />
      <ScopeFields
        view={view}
        route={draft.route}
        environmentId={draft.environmentId}
        disabled={locked || Boolean(source)}
        onChange={patch}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium">
          Subject
          <Input
            maxLength={64}
            value={draft.subject}
            disabled={locked}
            onChange={event => patch({ subject: event.target.value })}
          />
        </label>
        <label className="space-y-1 text-xs font-medium">
          Property
          <Input
            maxLength={64}
            value={draft.property}
            disabled={locked}
            onChange={event => patch({ property: event.target.value })}
          />
        </label>
      </div>
      <label className="block space-y-1 text-xs font-medium">
        Value
        <Input
          maxLength={180}
          value={draft.value}
          disabled={busy}
          onChange={event => patch({ value: event.target.value })}
        />
      </label>
      <SaveDecision sources={sources} draft={draft} disabled={busy || !valid} save={save} />
    </div>
  )
}
