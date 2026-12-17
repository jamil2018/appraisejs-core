'use client'

import { AgentIcon } from '@/components/agent-activity/agent-activity'
import { ArrowRight, Check, PencilLine } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { chatComposerFormId } from '@/lib/conversation/workspace-request'

type Props = {
  prompt: string
  selectionMode?: 'single' | 'multiple'
  suggestions?: string[]
  recommendFirst?: boolean
  // Fixed decisions are selected here, then confirmed with the enclosing form.
  fixedChoices?: boolean
  previous?: string
  pending?: boolean
  answer: string
  onChange: (value: string) => void
  onSubmit?: (value: string) => void
}

export function AnalysisAnswerOptions({
  selectionMode,
  recommendFirst = true,
  fixedChoices = false,
  prompt,
  suggestions,
  previous,
  pending,
  answer,
  onChange,
  onSubmit,
}: Props) {
  const inputId = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  // Session drafts arrive after mount. Respect an explicit toggle for this question.
  const [customOverride, setCustom] = useState<boolean>()
  const custom = customOverride ?? Boolean(answer.trim() && answer !== previous)
  const [selected, setSelected] = useState<string>()
  const choices = [
    ...new Set(suggestions?.map(value => value.trim()).filter(value => value && !/^other[.…]*$/i.test(value))),
  ]
  const showInput = !fixedChoices && (!choices.length || custom)
  const row =
    'group flex h-auto min-h-11 w-full min-w-0 justify-start gap-3 whitespace-normal rounded-xl border border-border/70 bg-background px-3 py-2.5 text-left text-sm font-medium shadow-none motion-safe:transition-colors hover:border-primary/40 hover:bg-muted/60'
  function submission(value: string) {
    if (fixedChoices)
      return { type: 'button' as const, 'aria-pressed': answer === value, onClick: () => onChange(value) }
    return onSubmit
      ? {
          type: 'button' as const,
          onClick: () => {
            setSelected(value)
            onSubmit(value)
          },
        }
      : { type: 'submit' as const, form: chatComposerFormId, name: 'analysisAnswer', value }
  }
  if (selectionMode === 'multiple' && choices.length)
    return (
      <MultipleAnswers
        choices={choices}
        prompt={prompt}
        previous={previous}
        pending={pending}
        answer={answer}
        onChange={onChange}
        onSubmit={onSubmit}
      />
    )
  return (
    <div className="min-w-0 space-y-3">
      {choices.length > 0 && (
        <div className="grid min-w-0 grid-cols-1 gap-2" role="group" aria-label={`Suggested answers for ${prompt}`}>
          {choices.map((choice, index) => (
            <Button
              key={choice}
              variant="outline"
              className={row + ' aria-pressed:border-primary aria-pressed:bg-primary/5'}
              disabled={pending || choice === previous?.trim()}
              aria-label={recommendFirst && index === 0 ? `${choice}, recommended` : choice}
              {...submission(choice)}
            >
              <span
                aria-hidden="true"
                className="grid size-6 shrink-0 place-items-center rounded-lg bg-muted text-xs text-muted-foreground"
              >
                {pending && selected === choice ? <AgentIcon kind="write" /> : index + 1}
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {choice}
                {recommendFirst && index === 0 && (
                  <span className="ms-2 inline-block text-xs font-normal text-muted-foreground">Recommended</span>
                )}
              </span>
              {fixedChoices ? (
                answer === choice && <Check aria-hidden="true" className="shrink-0 text-primary" />
              ) : (
                <ArrowRight
                  aria-hidden="true"
                  className="shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
                />
              )}
            </Button>
          ))}
          {!fixedChoices && (
            <Button
              type="button"
              variant="outline"
              className={row}
              disabled={pending}
              aria-expanded={custom}
              aria-controls={custom ? inputId : undefined}
              onClick={() => {
                setCustom(!custom)
                if (!custom) requestAnimationFrame(() => input.current?.focus())
              }}
            >
              <span className="grid size-6 place-items-center rounded-lg bg-muted text-muted-foreground">
                <PencilLine aria-hidden="true" />
              </span>
              Other
            </Button>
          )}
        </div>
      )}
      {showInput && (
        <div className="space-y-2 motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1">
          <Label className="text-xs text-muted-foreground" htmlFor={inputId}>
            {previous ? 'Correct answer' : 'Your answer'}
            <span className="sr-only">: {prompt}</span>
          </Label>
          <Textarea
            ref={input}
            id={inputId}
            className="min-h-16 resize-y rounded-xl bg-muted/40"
            disabled={pending}
            rows={2}
            value={answer}
            onChange={event => onChange(event.target.value)}
            placeholder="Write your answer"
          />
          <Button
            className="w-full rounded-xl sm:ml-auto sm:flex sm:w-auto"
            disabled={pending || !answer.trim() || answer.trim() === previous?.trim()}
            {...submission(answer.trim())}
            variant={previous ? 'outline' : 'default'}
          >
            {pending ? 'Recording…' : previous ? 'Record correction' : 'Record answer'}
          </Button>
        </div>
      )}
    </div>
  )
}

// One answer head per question. Use the same readable list for session drafts,
// corrections, chat and follow-up analysis. Keep free text separate from choice labels.
function MultipleAnswers({
  choices,
  prompt,
  previous,
  pending,
  answer,
  onChange,
  onSubmit,
}: Props & { choices: string[] }) {
  const [edited, setEdited] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const inputId = useId()
  const labels = [...new Set(choices.map(choice => choice.replace(/[\r\n]+/g, ' ')))]
  const draft = answer || (!edited && previous) || ''
  const lines = draft.split('\n')
  const checked = new Set<string>()
  for (const line of lines) {
    if (!line.startsWith('• ') || !labels.includes(line.slice(2))) break
    checked.add(line.slice(2))
  }
  const rest = lines.slice(checked.size).join('\n')
  const other = rest ? rest.replace(/^Other — /, '') : undefined
  function format(selected: Set<string>, custom?: string) {
    const rows = labels.filter(label => selected.has(label)).map(label => '• ' + label)
    if (custom !== undefined) rows.push('Other — ' + custom)
    return rows.join('\n')
  }
  function update(selected: Set<string>, custom?: string) {
    setEdited(true)
    onChange(format(selected, custom))
  }
  const value = format(checked, other?.trim())
  const tooLong = value.length > 8000
  const disabled = pending || !value || tooLong || (other !== undefined && !other.trim()) || value === previous?.trim()
  const row =
    'flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-border/70 bg-background px-3 py-2.5 text-sm font-medium hover:bg-muted/60 has-[:checked]:border-primary/60 has-[:checked]:bg-primary/5 has-[:disabled]:cursor-default has-[:disabled]:opacity-60'
  return (
    <fieldset disabled={pending} className="min-w-0 space-y-2" aria-label={prompt}>
      <legend className="mb-2 text-xs text-muted-foreground">Select all that apply</legend>
      {labels.map(label => (
        <label key={label} className={row}>
          <input
            type="checkbox"
            className="app-focus size-4 shrink-0 accent-primary"
            checked={checked.has(label)}
            onChange={event => {
              const next = new Set(checked)
              if (event.target.checked) next.add(label)
              else next.delete(label)
              update(next, other)
            }}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        </label>
      ))}
      <label className={row}>
        <input
          type="checkbox"
          className="app-focus size-4 shrink-0 accent-primary"
          checked={other !== undefined}
          aria-controls={other !== undefined ? inputId : undefined}
          onChange={event => {
            update(checked, event.target.checked ? '' : undefined)
            if (event.target.checked) requestAnimationFrame(() => input.current?.focus())
          }}
        />
        Other
      </label>
      {other !== undefined && (
        <Textarea
          ref={input}
          id={inputId}
          rows={2}
          aria-label={'Other answer for ' + prompt}
          value={other}
          onChange={event => update(checked, event.target.value)}
          placeholder="Write your answer"
          className="min-h-16 resize-y rounded-xl bg-muted/40"
        />
      )}
      {tooLong && (
        <p role="alert" className="text-sm text-destructive">
          Shorten your answer to 8,000 characters or fewer.
        </p>
      )}
      <div className="flex items-center justify-between gap-3 pt-1">
        <span aria-live="polite" className="text-xs text-muted-foreground">
          {checked.size + Number(Boolean(other?.trim()))} selected
        </span>
        <Button
          size="sm"
          disabled={disabled}
          {...(onSubmit
            ? { type: 'button' as const, onClick: () => onSubmit(value) }
            : { type: 'submit' as const, form: chatComposerFormId, name: 'analysisAnswer', value })}
        >
          {pending ? 'Recording…' : previous ? 'Record correction' : 'Record answer'}
        </Button>
      </div>
    </fieldset>
  )
}
