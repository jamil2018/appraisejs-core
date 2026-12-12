'use client'

import { Check, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export type JourneyTemplateOption = { id: string; name: string; description: string }

export function JourneyTemplatePicker({
  options,
  value,
  onChange,
  disabled,
}: {
  options: JourneyTemplateOption[]
  value?: string
  onChange: (value?: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const label =
    options.find(option => option.id === value)?.name ?? (value ? 'Unavailable template' : 'Standard Journey')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            disabled={disabled}
            size="sm"
            variant="outline"
            aria-label={`Journey template: ${label}`}
            className="max-w-full rounded-full"
          />
        }
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        aria-label="Journey templates"
        align="end"
        side="top"
        className="max-h-[min(22rem,50dvh)] max-w-[calc(100vw-2rem)] overflow-y-auto p-2"
      >
        {[{ id: '', name: 'Standard Journey', description: 'Use the built-in Journey flow.' }, ...options].map(
          option => {
            const selected = (value ?? '') === option.id
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  onChange(option.id || undefined)
                  setOpen(false)
                }}
                className="app-focus flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-muted"
              >
                <span className="min-w-0 break-words text-sm">
                  {option.name}
                  {option.description && (
                    <span className="block text-xs text-muted-foreground">{option.description}</span>
                  )}
                </span>
                {selected && <Check className="size-4 shrink-0" aria-hidden="true" />}
              </button>
            )
          },
        )}
      </PopoverContent>
    </Popover>
  )
}
