'use client'

import { ProviderIcon } from '@/components/quality-journey/provider-icon'
export { ProviderIcon }
import type { ReactNode } from 'react'
import { ChevronDown, RotateCcw } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  defaultManagedWorkerModel,
  managedWorkerEfforts,
  managedWorkerProviderLabels,
  managedWorkerProviderSchema,
  managedWorkerProviders,
  type ManagedWorkerEffort,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'

const providers = managedWorkerProviders.map(value => ({ value, label: managedWorkerProviderLabels[value] }))
export function providerSetupHint(provider: ManagedWorkerProvider) {
  return `Set up ${managedWorkerProviderLabels[provider]} in Integrations → AI providers to use it.`
}

const effortLabels = { low: 'Low', medium: 'Medium', high: 'High' }
const efforts = [null, ...managedWorkerEfforts] as const

type ModelOption = { value: string; label: string; disabled?: boolean }

function displayModel(provider: ManagedWorkerProvider, selected: string | null, models: ModelOption[]) {
  const explicit = selected && models.find(model => model.value === selected)?.label
  const defaultId = defaultManagedWorkerModel[provider]
  const suggested = defaultId && models.find(model => model.value === defaultId)?.label
  const label = explicit || suggested || managedWorkerProviderLabels[provider]
  return label.replace(/^(GPT-\d+(?:\.\d+)?)-(Sol|Astra|Luna)$/, '$1 $2')
}

type JourneyComposerSettingsProps = {
  provider: ManagedWorkerProvider
  models: ModelOption[]
  model: string | null
  effort: ManagedWorkerEffort | null
  disabled: boolean
  onProviderChange: (value: ManagedWorkerProvider) => void
  onModelChange: (value: string | null) => void
  onEffortChange: (value: ManagedWorkerEffort | null) => void
  loadingModels?: boolean
  mode?: 'chat'
  unavailableProviders?: Partial<Record<ManagedWorkerProvider, string>>
  onOpenChange?: (open: boolean) => void
  chatSettings?: ReactNode
}

function EffortControl({
  effort,
  disabled,
  onEffortChange,
}: Pick<JourneyComposerSettingsProps, 'effort' | 'disabled' | 'onEffortChange'>) {
  const label = effort ? effortLabels[effort] : 'Provider default'
  const position = efforts.indexOf(effort)
  return (
    <div className="min-w-0 space-y-1.5 pt-1">
      <div className="text-center text-xs font-medium text-muted-foreground">{label}</div>
      <div className="journey-effort-scale">
        <div className="journey-effort-track" aria-hidden="true">
          <span style={{ width: `${(position / (efforts.length - 1)) * 100}%` }} />
        </div>
        <input
          aria-label="Effort"
          aria-valuetext={label}
          className="app-focus journey-effort-slider"
          disabled={disabled}
          min={0}
          max={efforts.length - 1}
          step={1}
          type="range"
          value={position}
          onChange={event => onEffortChange(efforts[Number(event.currentTarget.value)])}
        />
      </div>
      <div aria-hidden="true" className="flex justify-between px-2">
        {efforts.map(value => (
          <span key={value ?? 'default'} className="size-1 rounded-full bg-input" />
        ))}
      </div>
    </div>
  )
}

export function JourneyComposerSettings({
  provider,
  models,
  model,
  effort,
  disabled,
  onProviderChange,
  onModelChange,
  onEffortChange,
  mode,
  loadingModels,
  unavailableProviders,
  onOpenChange,
  chatSettings,
}: JourneyComposerSettingsProps) {
  const supportsEffort = mode !== 'chat' && provider !== 'CURSOR' && provider !== 'CHATGPT'
  if (provider === 'CURSOR') {
    models = models.map(option =>
      option.value === 'default[]'
        ? { ...option, label: option.label.startsWith('Unavailable') ? 'Unavailable (Auto)' : 'Auto' }
        : option,
    )
  }
  const providerOptions = providers.filter(
    option => option.value !== 'CODEX' || (mode !== 'chat' && provider === 'CODEX'),
  )
  const label = displayModel(provider, model, models)
  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label={
          supportsEffort
            ? `Model and effort settings: ${label}, ${effort ? effortLabels[effort] : 'Default'}`
            : `Provider and model settings: ${label}`
        }
        className={cn(
          'app-focus group inline-flex h-9 min-w-0 items-center gap-1.5 rounded-lg px-1.5 text-foreground transition-colors hover:bg-accent data-[popup-open]:bg-accent sm:gap-2 sm:px-2.5',
          mode === 'chat' && 'rounded-full px-2.5',
        )}
        disabled={disabled}
        title={label}
        type="button"
      >
        <ProviderIcon provider={provider} />
        <span className={cn('min-w-0 truncate', mode === 'chat' ? 'text-sm font-medium' : 'text-[13px] font-semibold')}>
          {label}
        </span>
        {supportsEffort && (
          <span className="hidden shrink-0 text-[11px] text-muted-foreground min-[370px]:inline">
            {effort ? effortLabels[effort] : 'Default'}
          </span>
        )}
        <ChevronDown
          aria-hidden="true"
          className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[popup-open]:rotate-180"
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={9}
        className={cn(
          'max-h-[var(--available-height)] w-[min(16.5rem,calc(100vw-2rem))] space-y-2 overflow-y-auto rounded-[0.875rem] border-border p-3',
          mode === 'chat' && 'rounded-2xl data-[ending-style]:scale-100 data-[starting-style]:scale-100',
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <ProviderIcon provider={provider} />
          <Select
            disabled={disabled || loadingModels || !models.some(option => !option.disabled)}
            items={models}
            onValueChange={value => onModelChange(value === 'default' ? null : value)}
            value={model ?? 'default'}
          >
            <SelectTrigger
              aria-label="Model"
              variant="quiet"
              className="h-8 min-w-0 px-1.5 text-xs font-semibold [&_svg]:size-3 [&_svg]:-rotate-90"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectGroup>
                {models.map(option => (
                  <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {supportsEffort && (
            <Button
              aria-label="Reset effort"
              title="Reset effort"
              className="size-7 shrink-0 rounded-full"
              disabled={disabled || effort === null}
              onClick={() => onEffortChange(null)}
              size="icon"
              variant="ghost"
              type="button"
            >
              <RotateCcw aria-hidden="true" className="size-3.5" />
            </Button>
          )}
        </div>
        {loadingModels ? (
          <p role="status" className="text-xs text-muted-foreground">
            Loading models…
          </p>
        ) : (
          mode === 'chat' &&
          !models.some(option => option.value === model && !option.disabled) && (
            <p role="status" className="text-xs text-muted-foreground">
              {unavailableProviders?.[provider]
                ? 'Models unavailable. Check the connection in Integrations.'
                : 'Selected model unavailable. Choose another model.'}
            </p>
          )
        )}
        {supportsEffort && <EffortControl effort={effort} disabled={disabled} onEffortChange={onEffortChange} />}
        <div className="flex items-center gap-2 border-t border-border/60 pt-1.5">
          <span className="shrink-0 text-xs text-muted-foreground">Provider</span>
          <Select
            disabled={disabled}
            items={providerOptions}
            onValueChange={value => onProviderChange(managedWorkerProviderSchema.parse(value))}
            value={provider}
          >
            <SelectTrigger
              aria-label="Provider"
              variant="quiet"
              className="h-auto min-h-7 min-w-0 whitespace-normal px-1.5 py-1 text-left text-xs [&>span:first-child]:whitespace-normal [&_svg]:size-3"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectGroup>
                {providerOptions.map(option => {
                  const hint = unavailableProviders?.[option.value]
                  const item = (
                    <SelectItem key={option.value} value={option.value} disabled={!!hint} aria-description={hint}>
                      <span className="flex min-w-0 items-center gap-2">
                        <ProviderIcon provider={option.value} />
                        <span className="truncate">{option.label}</span>
                      </span>
                    </SelectItem>
                  )
                  if (!hint) return item
                  return (
                    <Tooltip key={option.value}>
                      <TooltipTrigger render={<div className="cursor-not-allowed" />} delay={0} tabIndex={-1}>
                        {item}
                      </TooltipTrigger>
                      <TooltipContent side="left" className="max-w-60">
                        {hint}
                      </TooltipContent>
                    </Tooltip>
                  )
                })}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {mode === 'chat' && chatSettings}
      </PopoverContent>
    </Popover>
  )
}
