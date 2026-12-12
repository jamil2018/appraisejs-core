'use client'

import Link from 'next/link'
import { useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { withProjectScope } from '@/lib/project-scope'
import type { ScenarioProposalResult } from '@/lib/repository-collaboration/scenario-proposal'
import {
  notesForProposedChange,
  savedProposalsPath,
  saveScenarioProposalResponse,
  type SaveScenarioProposalResponse,
} from '@/lib/repository-collaboration/saved-scenario-proposal'
import type { ScenarioNote } from '@/lib/repository-collaboration/scenario-thread'

const confirmationDeadlineMs = 30_000

const errors = {
  stale: 'The approved snapshot changed. Refresh Changes and preview again. Your notes are still queued.',
  invalid: 'AppraiseJS could not match this feedback to the preview. Your notes are still queued.',
  unavailable: 'Save could not be confirmed. Retry this same proposal, or open Return to review from Changes.',
}

export function SaveScenarioProposal({
  project,
  body,
  notes,
  proposal,
  carriedNote,
  onSavePendingChange,
  backToNotes,
}: {
  project: string
  body: string
  notes: ScenarioNote[]
  proposal: ScenarioProposalResult
  carriedNote?: string
  onSavePendingChange: (pending: boolean) => void
  backToNotes: () => void
}) {
  const group = useId()
  const active = useRef(false)
  const eligible = notesForProposedChange(notes, proposal)
  const [addressed, setAddressed] = useState(eligible.find(note => note.id === carriedNote)?.id ?? '')
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<SaveScenarioProposalResponse>()
  const uncertain = result?.status === 'unavailable'

  async function confirm() {
    if (active.current || result?.status === 'saved') return
    active.current = true
    setPending(true)
    onSavePendingChange(true)
    setResult(undefined)
    const controller = new AbortController()
    const deadline = window.setTimeout(() => controller.abort(), confirmationDeadlineMs)
    try {
      const response = await fetch('/api/collaboration/saved-scenario-proposals?' + new URLSearchParams({ project }), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirm: 'save-local-proposal',
          preview: JSON.parse(body),
          proposal,
          notes,
          addressed: addressed || undefined,
        }),
      })
      setResult(saveScenarioProposalResponse.parse(await response.json()))
    } catch {
      setResult({ status: 'unavailable' })
    } finally {
      window.clearTimeout(deadline)
      active.current = false
      setPending(false)
      onSavePendingChange(false)
    }
  }

  if (result?.status === 'saved')
    return (
      <div className="space-y-1 border-t pt-2">
        <p role="status">Proposal saved on this AppraiseJS installation.</p>
        <Link
          className="app-focus inline-flex min-h-11 items-center text-primary underline"
          prefetch={false}
          href={withProjectScope(savedProposalsPath + '/' + result.id, project)}
        >
          Open saved proposal
        </Link>
      </div>
    )

  return (
    <div className="space-y-2 border-t pt-2">
      <fieldset disabled={pending || uncertain} className="min-w-0 space-y-1">
        <legend className="font-medium">Feedback addressed by this change</legend>
        <label className="flex min-h-9 items-center gap-2">
          <input
            className="app-focus"
            type="radio"
            name={group}
            checked={!addressed}
            onChange={() => setAddressed('')}
          />
          Leave all feedback open
        </label>
        {eligible.map(note => (
          <label key={note.id} className="flex min-h-9 min-w-0 items-center gap-2">
            <input
              className="app-focus"
              type="radio"
              name={group}
              checked={addressed === note.id}
              onChange={() => setAddressed(note.id)}
            />
            <span className="[overflow-wrap:anywhere]">{note.text}</span>
          </label>
        ))}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Save the compiled diff and queued notes for later review. The proposal stays unrun.
      </p>
      {pending && (
        <p role="status" className="sr-only">
          Saving proposal…
        </p>
      )}
      {result && (
        <p role="alert" className="text-sm">
          {errors[result.status]}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={pending} className="min-h-11 sm:min-h-8" onClick={() => void confirm()}>
          {pending ? 'Saving proposal…' : 'Save proposal'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending || uncertain}
          onClick={() => {
            if (!active.current) backToNotes()
          }}
        >
          Back to notes
        </Button>
      </div>
    </div>
  )
}
