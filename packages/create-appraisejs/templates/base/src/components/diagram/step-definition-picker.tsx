'use client'

import { Check, ChevronsUpDown, ExternalLink } from 'lucide-react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { withProjectScope } from '@/lib/project-scope'
import { cn } from '@/lib/utils'
import type { StepDefinitionOption } from '@/types/step-definition-option'

type StepDefinitionPickerProps = {
  definitions: StepDefinitionOption[]
  value?: StepDefinitionOption
  onChange: (definition: StepDefinitionOption | undefined) => void
  id?: string
  showReusableSteps?: boolean
}

function keyOf(definition: StepDefinitionOption): string {
  return `${definition.reference.id}@${definition.reference.version}@${definition.reference.definitionHash}`
}

export function StepDefinitionPicker({
  definitions,
  value,
  onChange,
  id = 'step-definition',
  showReusableSteps = false,
}: StepDefinitionPickerProps) {
  const params = useSearchParams()
  const projectId = params?.get('project')
  const manageHref = projectId ? withProjectScope('/step-definitions', projectId) : '/step-definitions'
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return normalized
      ? definitions.filter(definition =>
          `${definition.title} ${definition.signature}`.toLowerCase().includes(normalized),
        )
      : definitions
  }, [definitions, query])

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 sm:min-w-64">
      <Label htmlFor={id}>{showReusableSteps ? 'Reusable steps' : 'Step Definition'}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              id={id}
              type="button"
              variant="outline"
              role="combobox"
              aria-label="Step Definition results"
              aria-expanded={open}
              aria-controls={`${id}-list`}
              className="h-9 w-full justify-between px-3 py-2 text-left font-normal"
            >
              <span className="min-w-0 truncate">
                {value ? value.title : showReusableSteps ? 'Choose a reusable step' : 'Select a ready Step Definition'}
              </span>
              <ChevronsUpDown data-icon="inline-end" className="text-muted-foreground" aria-hidden />
            </Button>
          }
        />
        <PopoverContent align="start" className="w-[var(--anchor-width)] overflow-hidden p-0">
          <Command className="bg-transparent" shouldFilter={false}>
            <CommandInput value={query} placeholder="Search ready Step Definitions" onValueChange={setQuery} />
            <CommandList
              className="overscroll-contain [scrollbar-color:rgba(255,255,255,0.18)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border [&::-webkit-scrollbar-thumb]:border-border [&::-webkit-scrollbar-thumb]:bg-accent [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-2"
              id={`${id}-list`}
              onWheel={event => {
                event.preventDefault()
                event.stopPropagation()
                event.currentTarget.scrollTop += event.deltaY
              }}
            >
              <CommandEmpty>No ready Step Definitions match.</CommandEmpty>
              <CommandGroup heading={showReusableSteps ? 'Reusable steps' : 'Ready Step Definitions'}>
                {filtered.map(definition => {
                  const selected = value ? keyOf(value) === keyOf(definition) : false
                  return (
                    <CommandItem
                      key={keyOf(definition)}
                      value={keyOf(definition)}
                      className="mx-1 items-start rounded-lg border border-transparent py-3 data-[selected=true]:border-selection-border data-[selected=true]:bg-selection-surface data-[selected=true]:text-selection"
                      onSelect={() => {
                        onChange(definition)
                        setOpen(false)
                        setQuery('')
                      }}
                    >
                      <Check
                        className={cn('mt-0.5 text-selection', selected ? 'opacity-100' : 'opacity-0')}
                        aria-hidden
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="font-medium">{definition.title}</span>
                        <span className="break-words text-xs text-muted-foreground">{definition.signature}</span>
                        <span className="text-xs text-muted-foreground">
                          {definition.reference.id} · v{definition.reference.version} · {definition.inputs.length}{' '}
                          {definition.inputs.length === 1 ? 'input' : 'inputs'}
                        </span>
                      </span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
          {showReusableSteps && (
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-t p-2 text-xs">
              <span className="text-muted-foreground">Cucumber runtime</span>
              <Link
                href={manageHref}
                target="_blank"
                rel="noopener"
                className="app-focus inline-flex items-center gap-1 text-info underline"
              >
                Manage reusable steps <ExternalLink className="size-3" aria-hidden="true" />
                <span className="sr-only"> (opens in a new tab)</span>
              </Link>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {definitions.length === 0 ? (
        <p className="rounded-lg border border-warning-border bg-warning-surface p-3 text-sm text-warning">
          No ready Step Definitions are available.
        </p>
      ) : null}
    </div>
  )
}
