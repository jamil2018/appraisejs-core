'use client'
import { NativeSelect } from '@/components/ui/native-select'
import { Checkbox } from '@/components/ui/checkbox'

type Routing = {
  secondaryModel: string
  autoRoute: boolean
  delegate: boolean
  maxWorkers: 1 | 2
}

type Model = { value: string; label: string; disabled?: boolean }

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
  return (
    <div className="space-y-2 border-t border-border/60 pt-2 text-xs">
      <p className="font-medium">Optional model routing</p>
      <label className="block space-y-1 text-muted-foreground">
        <span>Secondary model</span>
        <NativeSelect
          aria-label="Secondary model"
          className="h-8 text-xs"
          disabled={disabled || !alternatives.length}
          value={selected ? routing?.secondaryModel : ''}
          onChange={event => {
            const secondaryModel = event.target.value
            onPrimaryOnlyChange(false)
            onRoutingChange(
              secondaryModel ? { secondaryModel, autoRoute: false, delegate: false, maxWorkers: 1 } : undefined,
            )
          }}
        >
          <option value="">Use primary model only</option>
          {alternatives.map(option => (
            <option key={option.value} value={option.value}>
              {option.value === 'default[]' ? 'Auto' : option.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      {selected && (
        <p className="text-muted-foreground">
          Use /scenarios summarize, /report summarize, /runs summarize or /inventory summarize.
        </p>
      )}
      <label className="flex items-start gap-2">
        <Checkbox
          aria-label="Automatically route known short tasks"
          checked={selected && !!routing?.autoRoute}
          className="mt-0.5"
          disabled={disabled || !selected}

          onCheckedChange={checked => {
            if (routing && selected) onRoutingChange({ ...routing, autoRoute: checked === true })
          }}
        />
        <span>Automatically use secondary model for supported short commands</span>
      </label>
      <label className="flex items-start gap-2">
        <Checkbox
          aria-label="Allow primary model to delegate tasks"
          checked={selected && !!routing?.delegate}
          className="mt-0.5"
          disabled={disabled || !selected}

          onCheckedChange={checked => {
            if (routing && selected) onRoutingChange({ ...routing, delegate: checked === true })
          }}
        />
        <span>Allow primary model to delegate read-only subtasks</span>
      </label>
      {selected && routing?.delegate && (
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
      {(routing?.autoRoute || routing?.delegate) && (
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
      <p className="text-muted-foreground">
        Off by default. Secondary requests use the selected account and may consume provider quota.
      </p>
    </div>
  )
}
