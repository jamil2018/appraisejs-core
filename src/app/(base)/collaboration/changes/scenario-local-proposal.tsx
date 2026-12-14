'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  scenarioProposalPreview,
  type ScenarioPreviewRequest,
  type ScenarioProposalPreview,
  type ScenarioProposalResult,
  type ScenarioProposalTarget,
} from '@/lib/repository-collaboration/scenario-proposal'

import { carriedScenarioValue } from '@/lib/repository-collaboration/scenario-proposal-expected'
import type { ScenarioNote } from '@/lib/repository-collaboration/scenario-thread'

import { SaveScenarioProposal } from './scenario-proposal-save'

import { DiffReplacement } from './diff-line'

function usePreview(project: string, body?: string, attempt = 0) {
  const [result, setResult] = useState<{ body: string; attempt: number; preview: ScenarioProposalPreview }>()
  useEffect(() => {
    if (!body) return
    const controller = new AbortController()
    const requestBody = body
    async function preview() {
      try {
        const response = await fetch(
          '/api/collaboration/scenario-proposal-preview?' + new URLSearchParams({ project }),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: requestBody,
          },
        )
        const value = scenarioProposalPreview.parse(await response.json())
        if (!controller.signal.aborted) setResult({ body: requestBody, attempt, preview: value })
      } catch {
        if (!controller.signal.aborted) setResult({ body: requestBody, attempt, preview: { status: 'unavailable' } })
      }
    }
    void preview()
    return () => controller.abort()
  }, [attempt, body, project])
  return body && result?.body === body && result.attempt === attempt ? result.preview : undefined
}

const scopeMessages = {
  stale: 'The approved scenario or snapshot changed. Reopen Changes to preview the current revision.',
  invalid: 'The project or selected code could not be verified.',
  unavailable: 'AppraiseJS could not compile or verify this local preview.',
}
const unsupportedMessages = {
  selection: 'Preview is available for supported title or route values on selected added lines.',
  shared: 'This batch includes a shared helper. Shared changes stay in local feedback only.',
  edit: 'Choose a verified assertion and enter a plain title or a local path such as /checkout.',
  unchanged: 'Enter an expected value that differs from the approved one.',
}

function PreviewMessage({ result }: { result: ScenarioProposalPreview }) {
  if (result.status === 'verified' || result.status === 'compiled') return null
  const message = result.status === 'unsupported' ? unsupportedMessages[result.reason] : scopeMessages[result.status]
  return <p role="status">{message}</p>
}

function ProposalDiff({ proposal }: { proposal: ScenarioProposalResult }) {
  const region = useRef<HTMLElement>(null)
  useEffect(() => {
    region.current?.focus()
  }, [])
  return (
    <section ref={region} tabIndex={-1} aria-label="Proposed diff" className="app-focus min-w-0 space-y-2">
      <p role="status" className="font-medium">
        Local compiled proposal
      </p>
      <p className="text-muted-foreground [overflow-wrap:anywhere]">{proposal.path}</p>
      <ul className="space-y-2">
        {proposal.changes.flatMap(item =>
          item.kind === 'assertion'
            ? [
                <li key={item.line}>
                  <DiffReplacement path={proposal.path} {...item} />
                </li>,
              ]
            : [],
        )}
      </ul>
      <details>
        <summary className="app-focus cursor-pointer">Generated plan hash</summary>
        <ul className="pt-2">
          {proposal.changes.flatMap(item =>
            item.kind === 'metadata'
              ? [
                  <li key={item.line}>
                    <DiffReplacement path={proposal.path} {...item} />
                  </li>,
                ]
              : [],
          )}
        </ul>
      </details>
    </section>
  )
}

type Carry = ReturnType<typeof carriedScenarioValue>

function AssertionEdit({
  target,
  carried,
  pending,
  resetPreview,
  preview,
}: {
  target: ScenarioProposalTarget
  carried: Carry
  pending: boolean
  resetPreview: () => void
  preview: (expected: string, addressed?: string) => void
}) {
  const id = useId()
  const [expected, setExpected] = useState(carried?.expected ?? '')
  const label = target.operation === 'title' ? 'Expected title' : 'Expected route text'
  const usingNote = Boolean(carried && carried.expected === expected)
  return (
    <div className="min-w-0 space-y-2 border-t pt-2">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <Input
        id={id}
        aria-describedby={id + '-source'}
        value={expected}
        maxLength={160}
        onChange={event => {
          setExpected(event.target.value)
          resetPreview()
        }}
      />
      <p id={id + '-source'} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {usingNote ? 'From your line comment. Confirm the value in the preview.' : 'Enter the new expected value.'}
        {' Current value '}
        <code>{target.expected}</code>
        {target.operation === 'route' && ' · Matches part of the URL'}
      </p>
      <Button
        type="button"
        aria-label={target.operation === 'title' ? 'Preview revision for title' : 'Preview revision for route'}
        size="sm"
        variant="outline"
        className="min-h-11 sm:min-h-8"
        disabled={pending || !expected || expected === target.expected}
        onClick={() => preview(expected, usingNote ? carried?.noteId : undefined)}
      >
        {target.operation === 'title' ? 'Preview revision for title' : 'Preview revision for route'}
      </Button>
    </div>
  )
}

type PreviewProps = {
  project: string
  body: string
  notes: ScenarioNote[]
  notesOnly: ReactNode
  onSavePendingChange: (pending: boolean) => void
}

function VerifiedPreview({
  project,
  body,
  notes,
  notesOnly,
  onSavePendingChange,
  targets,
}: PreviewProps & { targets: ScenarioProposalTarget[] }) {
  const attempt = useRef(0)
  const [submitted, setSubmitted] = useState<{ body: string; attempt: number; addressed?: string }>()
  const result = usePreview(project, submitted?.body, submitted?.attempt)
  const request = JSON.parse(body) as ScenarioPreviewRequest
  const pending = Boolean(submitted && !result)
  const fields = targets
    .map(target => ({ target, carried: carriedScenarioValue(target, notes, request.references) }))
    .sort((a, b) => Number(Boolean(b.carried)) - Number(Boolean(a.carried)))
  return (
    <>
      <section aria-label="Revision preview" className="min-w-0 space-y-2 rounded-md border p-2 text-sm">
        <h3 className="font-medium">Revision preview</h3>
        <p className="text-muted-foreground">Preview the replacement in the generated scenario before saving.</p>
        <div hidden={result?.status === 'compiled'} className="space-y-2">
          {fields.map(({ target, carried }) => (
            <AssertionEdit
              key={target.step}
              target={target}
              carried={carried}
              pending={pending}
              resetPreview={() => setSubmitted(undefined)}
              preview={(expected, addressed) =>
                setSubmitted({
                  body: JSON.stringify({ ...request, edit: { step: target.step, expected } }),
                  attempt: ++attempt.current,
                  addressed,
                })
              }
            />
          ))}
        </div>
        {pending && <p role="status">Compiling a local preview…</p>}
        {result?.status === 'compiled' && submitted && (
          <>
            <ProposalDiff key={submitted.attempt} proposal={result.proposal} />
            <SaveScenarioProposal
              key={submitted.attempt}
              project={project}
              body={submitted.body}
              notes={notes}
              proposal={result.proposal}
              carriedNote={submitted.addressed}
              onSavePendingChange={onSavePendingChange}
              backToNotes={() => setSubmitted(undefined)}
            />
          </>
        )}
        {result && <PreviewMessage result={result} />}
      </section>
      {result?.status !== 'compiled' && !pending && notesOnly}
    </>
  )
}

export function LocalScenarioProposal(props: PreviewProps) {
  const result = usePreview(props.project, props.body)
  if (result?.status === 'verified') return <VerifiedPreview {...props} targets={result.targets} />
  return (
    <>
      {result ? <PreviewMessage result={result} /> : <p role="status">Checking selected lines…</p>}
      {props.notesOnly}
    </>
  )
}
