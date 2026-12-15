'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { designResponses, type DesignerCommand, type DesignerView } from '@/lib/quality-journey/designer'
import { probeNames } from './designer-authorization'
import { EvidenceLinks } from './designer-evidence'

type Question = DesignerView['questions'][number]
type Props = {
  preparing: boolean
  question: Question
  view: DesignerView
  disabled: boolean
  save: (command: DesignerCommand) => void
}

const questions: Record<string, string> = {
  REGION_MISMATCH: 'Should visitors still find search in the original location?',
  AMBIGUOUS_FIELD: 'Which search field should visitors use?',
  AMBIGUOUS_TARGET: 'Which visible control should this check use?',
  FIELD_NOT_FOUND: 'Where should visitors find the search field?',
  TRANSITION_UNCONFIRMED: 'What visible change should submission cause?',
  SIGNAL_NOT_FOUND: 'What should visitors see after submitting this example?',
  PUBLIC_EXAMPLE_REQUIRED: 'Which public example can we safely check?',
  BINDING_CHANGED: 'Should this check still use the reviewed control?',
  UNAPPROVED_SUBMISSION: 'Can you provide a read-only example within the approved scope?',
  DETAIL_TARGET_MISMATCH: 'Should this result still open the approved detail page?',
  UNRELATED_MATCHES: 'Should this query return any results?',
  STORED_CLAIM_DIFFERS: 'Which behavior should visitors expect now?',
}

export function DesignerQuestion({ question, view, disabled, save, preparing }: Props) {
  const [choice, setChoice] = useState<Question['choice']>(null)
  const [authorized, setAuthorized] = useState(false)
  const [editing, setEditing] = useState(!question.choice)
  const probe = view.probes.find(item => item.id === question.probeId)
  const title = probe ? probeNames[probe.kind] : 'Design check'
  const replace = choice === 'Expected change' || choice === 'Different context or data'
  const answered = !question.open || !editing
  const affected = view.requirements.filter(item => probe?.requirementIds.includes(item.id))
  const response = answered ? question.choice : choice
  return (
    <article aria-label={'Clarification for ' + title} className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <h3 className="font-medium">
        {title} · {questions[question.reason] ?? 'What should happen here?'}
      </h3>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Earlier claim</dt>
        <dd>{question.prior}</dd>
        <dt className="text-muted-foreground">Current check</dt>
        <dd>{question.current}</dd>
        <dt className="text-muted-foreground">Reason</dt>
        <dd>{question.reason.replaceAll('_', ' ').toLowerCase()}</dd>
        {affected.length > 0 && (
          <>
            <dt className="text-muted-foreground">Affected work</dt>
            <dd>
              <a className="app-focus text-selection underline" href="#design-scope">
                {affected.map(item => item.label).join(' · ')}
              </a>
            </dd>
          </>
        )}
      </dl>
      <EvidenceLinks observations={view.observations} ids={question.observationIds} />
      <form
        onChange={event => {
          if (event.target instanceof HTMLInputElement && event.target.name !== 'authorize') setAuthorized(false)
        }}
        className="space-y-3"
        onSubmit={event => {
          event.preventDefault()
          if (!choice || disabled || answered || (replace && !authorized)) return
          const data = new FormData(event.currentTarget)
          save({
            type: 'answer',
            questionId: question.id,
            choice,
            note: String(data.get('note') ?? ''),
          })
        }}
      >
        <div role="group" aria-label="Your decision" className="flex flex-wrap gap-2">
          {designResponses.map(option => (
            <Button
              key={option}
              type="button"
              size="sm"
              disabled={disabled || answered}
              variant={response === option ? 'default' : 'outline'}
              aria-pressed={response === option}
              className="h-auto min-h-8 whitespace-normal aria-pressed:disabled:opacity-100"
              onClick={() => {
                setChoice(option)
                setAuthorized(false)
              }}
            >
              {option}
            </Button>
          ))}
        </div>
        {answered ? (
          <>
            {question.note && <p className="whitespace-pre-wrap">{question.note}</p>}
            {question.open && (
              <p role="status" className="text-warning">
                This check remains unresolved. The earlier expectation is preserved.
              </p>
            )}
            {question.open && (
              <Button type="button" size="sm" disabled={disabled} variant="outline" onClick={() => setEditing(true)}>
                Revise answer
              </Button>
            )}
          </>
        ) : (
          <>
            {replace && (
              <p>
                {preparing ? 'Preparation' : 'Design'} can only recheck the approved example. Restore its context before
                resuming. Changing the location, test data or expected behavior requires a revised brief and approval.
              </p>
            )}
            {preparing && choice === 'Expected change' && question.reason === 'BINDING_CHANGED' && (
              <p>
                If the same behavior is verified with a changed binding, request a new scenario review. Existing
                approvals stay on their original revisions.
              </p>
            )}
            <label className="block" htmlFor={question.id + '-note'}>
              Your explanation
              <Textarea
                className="mt-1 min-h-16"
                id={question.id + '-note'}
                name="note"
                maxLength={1000}
                disabled={disabled}
                defaultValue={question.note}
                placeholder="Describe the intended behavior using public examples. Route permissions stay unchanged."
              />
            </label>
            {replace && probe && (
              <label className="flex items-start gap-2">
                <input
                  className="mt-1"
                  type="checkbox"
                  required
                  name="authorize"
                  checked={authorized}
                  onChange={event => setAuthorized(event.currentTarget.checked)}
                />
                I authorize another anonymous read-only check with these examples and paths. My answer describes intent.
                The designer must verify it again.
              </label>
            )}
            <Button disabled={disabled || !choice} type="submit" size="sm">
              Save answer
            </Button>
          </>
        )}
      </form>
    </article>
  )
}
