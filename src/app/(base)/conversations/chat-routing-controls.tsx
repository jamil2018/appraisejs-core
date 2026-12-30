'use client'
import { ChevronDown } from 'lucide-react'
import { NativeSelect } from '@/components/ui/native-select'
import { Checkbox } from '@/components/ui/checkbox'

type Routing = {
  secondaryModel: string
  autoRoute: boolean
  delegate: boolean
  maxWorkers: 1 | 2
}

type Model = { value: string; label: string; disabled?: boolean }

function routingStatus(primaryOnly: boolean, routing?: Routing) {
  if (primaryOnly) return 'Primary next'
  if (routing?.autoRoute) return routing.delegate ? 'Auto + delegate' : 'Auto'
  return routing?.delegate ? 'Delegation' : 'Off'
}

export function ChatRoutingControls({
  primaryModel,
  models,
  routing,
  disabled,
  primaryOnly,
  onRoutingChange,
  onPrimaryOnlyChange,
}: {
  primaryModel: string
  models: Model[]
  routing?: Routing
  disabled: boolean
  primaryOnly: boolean
  onRoutingChange: (routing: Routing | undefined) => void
  onPrimaryOnlyChange: (primaryOnly: boolean) => void
}) {
  const alternatives = models.filter(option => !option.disabled && option.value !== primaryModel)
  const selected = alternatives.some(option => option.value === routing?.secondaryModel)
  const status = routingStatus(primaryOnly, routing)
  return (
    <details className="group/routing border-t border-border/60 pt-1 text-xs">
      <summary className="app-focus flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-lg px-1 font-medium hover:bg-accent [&::-webkit-details-marker]:hidden">
        Model routing
        <span className="ml-auto truncate text-muted-foreground">{status}</span>
        <ChevronDown
          aria-hidden="true"
          className="size-3 shrink-0 text-muted-foreground group-open/routing:rotate-180"
        />
      </summary>
      <div className="space-y-2 pt-1">
        <label className="block space-y-1 text-muted-foreground">
          <span>Secondary model</span>
          <NativeSelect
            aria-label="Secondary model"
            className="h-8 text-xs"
            disabled={disabled || (!routing && !alternatives.length)}
            value={routing?.secondaryModel ?? ''}
            onChange={event => {
              const secondaryModel = event.target.value
              onPrimaryOnlyChange(false)
              onRoutingChange(
                secondaryModel ? { secondaryModel, autoRoute: false, delegate: false, maxWorkers: 1 } : undefined,
              )
            }}
          >
            <option value="">Use primary model only</option>
            {routing && !selected && (
              <option disabled value={routing.secondaryModel}>
                Unavailable ({routing.secondaryModel})
              </option>
            )}
            {alternatives.map(option => (
              <option key={option.value} value={option.value}>
                {option.value === 'default[]' ? 'Auto' : option.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        {selected && routing && (
          <>
            <label className="flex items-start gap-2">
              <Checkbox
                aria-label="Automatically route known short tasks"
                checked={routing.autoRoute}
                className="mt-0.5"
                disabled={disabled}
                onCheckedChange={checked => {
                  onRoutingChange({ ...routing, autoRoute: checked === true })
                }}
              />
              <span>Route short summaries automatically</span>
            </label>
            <label className="flex items-start gap-2">
              <Checkbox
                aria-label="Allow primary model to delegate tasks"
                checked={routing.delegate}
                className="mt-0.5"
                disabled={disabled}
                onCheckedChange={checked => {
                  onRoutingChange({ ...routing, delegate: checked === true })
                }}
              />
              <span>Delegate read-only subtasks</span>
            </label>
            {routing.delegate && (
              <label className="flex items-center justify-between gap-2">
                <span>Maximum workers</span>
                <NativeSelect
                  aria-label="Maximum workers"
                  className="h-8 text-xs"
                  disabled={disabled}
                  value={routing.maxWorkers}
                  onChange={event => onRoutingChange({ ...routing, maxWorkers: event.target.value === '2' ? 2 : 1 })}
                >
                  <option value="1">1</option>
                  <option value="2">2</option>
                </NativeSelect>
              </label>
            )}
            {(routing.autoRoute || routing.delegate) && (
              <label className="flex items-start gap-2 border-t border-border/60 pt-2">
                <Checkbox
                  aria-label="Use primary model for next message"
                  checked={primaryOnly}
                  className="mt-0.5"
                  disabled={disabled}
                  onCheckedChange={checked => onPrimaryOnlyChange(checked === true)}
                />
                <span>Use primary model for the next message</span>
              </label>
            )}
            {routing.autoRoute && (
              <p className="text-muted-foreground">
                Use /scenarios summarize, /report summarize, /runs summarize or /inventory summarize.
              </p>
            )}
          </>
        )}
        <p className="text-muted-foreground">Secondary requests may use your provider quota.</p>
      </div>
    </details>
  )
}
