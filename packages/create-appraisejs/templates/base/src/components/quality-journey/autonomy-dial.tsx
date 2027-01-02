'use client'

import { Radio } from '@base-ui/react/radio'
import { useId } from 'react'
import { useRegistrationEngine } from '@/components/projects/registration-engine'
import { Check, Gauge, ShieldAlert } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup } from '@/components/ui/radio-group'
import { journeyAutonomyOptions, journeyAutonomySchema, type JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { cn } from '@/lib/utils'

/** How far Appraise goes before it asks. Full autonomy stays highlighted for as long as it is on. */
export function AutonomyDial({
  value,
  onChange,
  disabled,
  scope,
}: {
  value: JourneyAutonomy
  onChange: (value: JourneyAutonomy) => void
  disabled?: boolean
  scope?: string
}) {
  const id = useId()
  const { nativeReview } = useRegistrationEngine()
  if (nativeReview) return <span className="text-xs text-muted-foreground">Ask at each step</span>
  const full = value === 'FULL'
  const Icon = full ? ShieldAlert : Gauge
  const { label } = journeyAutonomyOptions[value]
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Autonomy: ${label}`}
        title={`Autonomy: ${label}`}
        className={cn(
          'app-focus inline-flex h-9 min-w-0 items-center gap-1.5 rounded-full border border-transparent px-2 text-[13px] text-foreground transition-colors hover:bg-accent data-[popup-open]:bg-accent',
          full &&
            'border-warning-border bg-warning-surface font-semibold text-warning hover:bg-warning-surface data-[popup-open]:bg-warning-surface',
        )}
        disabled={disabled}
        type="button"
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className={cn('truncate', !full && 'hidden sm:inline')}>{label}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="max-h-[var(--available-height)] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-1.5"
      >
        <details className="text-xs text-muted-foreground">
          <summary className="app-focus flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
            <span>When should Journeys ask?</span>
            <span className="shrink-0 underline underline-offset-2">Learn more</span>
          </summary>
          <p className="px-2.5 pb-2 leading-relaxed">
            {scope} Appraise always pauses for questions, sign-in, personal details and the final report. Some data
            changes cannot be undone.
          </p>
        </details>
        <RadioGroup
          aria-label="Autonomy"
          className="gap-0.5"
          disabled={disabled}
          value={value}
          onValueChange={next => onChange(journeyAutonomySchema.parse(next))}
        >
          {journeyAutonomySchema.options.map(option => {
            const choice = journeyAutonomyOptions[option]
            return (
              <Radio.Root
                key={option}
                value={option}
                aria-label={choice.label}
                aria-describedby={`${id}-${option}`}
                className={cn(
                  'app-focus flex cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-accent',
                  option === 'FULL' && 'text-warning hover:bg-warning-surface',
                )}
              >
                <span>
                  <span className="block text-sm font-medium">{choice.label}</span>
                  <span
                    id={`${id}-${option}`}
                    className={cn('block text-xs leading-5', option !== 'FULL' && 'text-muted-foreground')}
                  >
                    {choice.description}
                  </span>
                </span>
                <Radio.Indicator className="shrink-0">
                  <Check aria-hidden="true" className="size-4" />
                </Radio.Indicator>
              </Radio.Root>
            )
          })}
        </RadioGroup>
      </PopoverContent>
    </Popover>
  )
}
