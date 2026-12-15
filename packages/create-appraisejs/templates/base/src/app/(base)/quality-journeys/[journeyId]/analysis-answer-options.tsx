'use client'

import { ArrowRight, LoaderCircle, PencilLine } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { chatComposerFormId } from '@/lib/conversation/workspace-request'

type Props = {
  prompt: string
  suggestions?: string[]
  recommendFirst?: boolean
  previous?: string
  pending?: boolean
  answer: string
  onChange: (value: string) => void
  onSubmit?: (value: string) => void
}

export function AnalysisAnswerOptions({
  recommendFirst = true,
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
  const [custom, setCustom] = useState(Boolean(answer.trim() && answer !== previous))
  const [selected, setSelected] = useState<string>()
  const choices = [
    ...new Set(suggestions?.map(value => value.trim()).filter(value => value && !/^other[.…]*$/i.test(value))),
  ]
  const showInput = !choices.length || custom
  const row =
    'group flex h-auto min-h-11 w-full min-w-0 justify-start gap-3 whitespace-normal rounded-xl border border-border/70 bg-background px-3 py-2.5 text-left text-sm font-medium shadow-none motion-safe:transition-colors hover:border-primary/40 hover:bg-muted/60'
  function submission(value: string) {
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
  return (
    <div className="min-w-0 space-y-3">
      {choices.length > 0 && (
        <div className="grid min-w-0 grid-cols-1 gap-2" role="group" aria-label={`Suggested answers for ${prompt}`}>
          {choices.map((choice, index) => (
            <Button
              key={choice}
              variant="outline"
              className={row}
              disabled={pending || choice === previous?.trim()}
              aria-label={recommendFirst && index === 0 ? `${choice}, recommended` : choice}
              {...submission(choice)}
            >
              <span
                aria-hidden="true"
                className="grid size-6 shrink-0 place-items-center rounded-lg bg-muted text-xs text-muted-foreground"
              >
                {pending && selected === choice ? <LoaderCircle className="motion-safe:animate-spin" /> : index + 1}
              </span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {choice}
                {recommendFirst && index === 0 && (
                  <span className="ms-2 inline-block text-xs font-normal text-muted-foreground">Recommended</span>
                )}
              </span>
              <ArrowRight
                aria-hidden="true"
                className="shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
              />
            </Button>
          ))}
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
