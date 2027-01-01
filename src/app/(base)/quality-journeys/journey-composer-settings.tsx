'use client'

import { ProviderIcon } from '@/components/quality-journey/provider-icon'
export { ProviderIcon }
import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  defaultManagedWorkerModel,
  managedWorkerEfforts,
  managedWorkerEffortSchema,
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
const efforts = [
  { value: 'default', label: 'Default' },
  ...managedWorkerEfforts.map(value => ({ value, label: effortLabels[value] })),
]

type ModelOption = { value: string; label: string; disabled?: boolean }

function grokModelLabel(option: ModelOption) {
  if (option.value !== 'default[]') return option
  return { ...option, label: option.label.startsWith('Unavailable') ? 'Unavailable (Auto)' : 'Auto' }
}

function modelSettingsLabel(label: string, supportsEffort: boolean, effort: ManagedWorkerEffort | null) {
  if (!supportsEffort) return `Provider and model settings: ${label}`
  return `Model and effort settings: ${label}, ${effort ? effortLabels[effort] : 'Default'}`
}

function displayModel(
  provider: ManagedWorkerProvider,
  selected: string | null,
  models: ModelOption[],
  unavailable?: boolean,
) {
  if (unavailable) return 'Choose a model'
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
  unavailableSelection?: boolean
  mode?: 'chat'
  unavailableProviders?: Partial<Record<ManagedWorkerProvider, string>>
  onOpenChange?: (open: boolean) => void
  chatSettings?: ReactNode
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
  unavailableSelection,
  chatSettings,
}: JourneyComposerSettingsProps) {
  const supportsEffort = provider !== 'CURSOR'
  if (provider === 'CURSOR') models = models.map(grokModelLabel)
  const providerOptions = providers.filter(
    option => option.value !== 'CODEX' || (mode !== 'chat' && provider === 'CODEX'),
  )
  const label = displayModel(provider, model, models, unavailableSelection)
  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label={modelSettingsLabel(label, supportsEffort, effort)}
        className="app-focus group inline-flex h-9 min-w-0 items-center gap-1.5 rounded-lg px-1.5 text-foreground transition-colors hover:bg-accent data-[popup-open]:bg-accent sm:gap-2 sm:px-2.5"
        disabled={disabled}
        title={label}
        type="button"
      >
        <ProviderIcon provider={provider} />
        <span className="min-w-0 truncate text-sm font-medium">{label}</span>
        {supportsEffort && effort && (
          <span className="hidden shrink-0 text-[11px] text-muted-foreground min-[370px]:inline">
            {effortLabels[effort]}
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
        className="max-h-[var(--available-height)] w-[min(16.5rem,calc(100vw-2rem))] space-y-2 overflow-y-auto rounded-[0.875rem] border-border p-3"
      >
        <ModelPicker
          provider={provider}
          models={models}
          disabled={disabled}
          model={model}
          unavailableSelection={unavailableSelection}
          onModelChange={onModelChange}
          loadingModels={loadingModels}
          mode={mode}
          unavailableProviders={unavailableProviders}
        />
        <div className="flex items-center gap-2 border-t border-border/60 pt-1.5">
          <span className="w-12 shrink-0 text-xs text-muted-foreground">Provider</span>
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
        {supportsEffort && !unavailableSelection && (
          <div className="flex items-center gap-2">
            <span className="w-12 shrink-0 text-xs text-muted-foreground">Effort</span>
            <Select
              items={efforts}
              disabled={disabled}
              value={effort ?? 'default'}
              onValueChange={value =>
                onEffortChange(value === 'default' ? null : managedWorkerEffortSchema.parse(value))
              }
            >
              <SelectTrigger aria-label="Effort" variant="quiet" className="h-7 min-w-0 px-1.5 text-xs [&_svg]:size-3">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectGroup>
                  {efforts.map(option => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )}
        {mode === 'chat' && chatSettings}
      </PopoverContent>
    </Popover>
  )
}

function ModelPicker({
  provider,
  models,
  disabled,
  model,
  onModelChange,
  loadingModels,
  mode,
  unavailableProviders,
  unavailableSelection,
}: Pick<
  JourneyComposerSettingsProps,
  | 'unavailableSelection'
  | 'provider'
  | 'models'
  | 'disabled'
  | 'model'
  | 'onModelChange'
  | 'loadingModels'
  | 'mode'
  | 'unavailableProviders'
>) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <ProviderIcon provider={provider} />
        <Select
          disabled={disabled || loadingModels || !models.some(option => !option.disabled)}
          items={models}
          onValueChange={value => onModelChange(value === 'default' ? null : value)}
          value={unavailableSelection ? null : (model ?? 'default')}
        >
          <SelectTrigger
            aria-label="Model"
            variant="quiet"
            className="h-8 min-w-0 px-1.5 text-xs font-semibold [&_svg]:size-3 [&_svg]:-rotate-90"
          >
            <SelectValue placeholder="Choose a model" />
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
      </div>
      <ModelStatus
        loading={loadingModels}
        unavailable={unavailableProviders?.[provider]}
        missing={mode === 'chat' && !models.some(option => option.value === model && !option.disabled)}
      />
    </>
  )
}

function ModelStatus({ loading, unavailable, missing }: { loading?: boolean; unavailable?: string; missing: boolean }) {
  if (loading)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Loading models…
      </p>
    )
  if (!missing) return null
  return (
    <p role="status" className="text-xs text-muted-foreground">
      {unavailable
        ? 'Models unavailable. Check the connection in Integrations.'
        : 'Selected model unavailable. Choose another model.'}
    </p>
  )
}
