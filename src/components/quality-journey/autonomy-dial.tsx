'use client'

import { ChevronDown, Gauge, ShieldAlert } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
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
  const full = value === 'FULL'
  const Icon = full ? ShieldAlert : Gauge
  const { label } = journeyAutonomyOptions[value]
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Autonomy: ${label}`}
        title={`Autonomy: ${label}`}
        className={cn(
          'app-focus group inline-flex h-9 min-w-0 items-center gap-1.5 rounded-full border border-transparent px-2 text-[13px] text-foreground transition-colors hover:bg-accent data-[popup-open]:bg-accent',
          full &&
            'border-warning-border bg-warning-surface font-semibold text-warning hover:bg-warning-surface data-[popup-open]:bg-warning-surface',
        )}
        disabled={disabled}
        type="button"
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className={cn('truncate', !full && 'hidden sm:inline')}>{label}</span>
        <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={9}
        className="max-h-[var(--available-height)] w-[min(22rem,calc(100vw-2rem))] space-y-2 overflow-y-auto rounded-2xl p-3"
      >
        <p className="text-sm font-medium">How much should Appraise do on its own?</p>
        <RadioGroup
          aria-label="Autonomy"
          className="gap-1"
          disabled={disabled}
          value={value}
          onValueChange={next => onChange(journeyAutonomySchema.parse(next))}
        >
          {journeyAutonomySchema.options.map(option => (
            <label
              key={option}
              className={cn(
                'flex cursor-pointer items-start gap-2.5 rounded-xl border border-transparent p-2 hover:bg-muted',
                option === 'FULL' && 'border-warning-border bg-warning-surface hover:bg-warning-surface',
              )}
            >
              <RadioGroupItem
                value={option}
                aria-label={journeyAutonomyOptions[option].label}
                aria-describedby={`autonomy-${option}`}
                className="mt-0.5"
              />
              <span className="min-w-0 space-y-0.5">
                <span
                  className={cn(
                    'flex items-center gap-1.5 text-sm font-medium',
                    option === 'FULL' && 'font-semibold text-warning',
                  )}
                >
                  {option === 'FULL' && <ShieldAlert aria-hidden="true" className="size-4 shrink-0" />}
                  {journeyAutonomyOptions[option].label}
                </span>
                <span
                  id={`autonomy-${option}`}
                  className={cn('block text-xs', option === 'FULL' ? 'text-foreground' : 'text-muted-foreground')}
                >
                  {journeyAutonomyOptions[option].description}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        <p className="text-xs text-muted-foreground">
          {scope} Appraise always stops for questions, sign-in, personal details and the final report.
        </p>
      </PopoverContent>
    </Popover>
  )
}
