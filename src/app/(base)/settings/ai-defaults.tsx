import { useId, useState } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { chatReplyModels } from '@/lib/conversation/reply-selection-models'
import { journeyAutonomyOptions } from '@/lib/quality-journey/autonomy'
import {
  managedWorkerEfforts,
  managedWorkerOptions,
  managedWorkerProviderLabels,
  managedWorkerProviders,
  managedWorkerProviderSchema,
  type ManagedWorkerModelOption,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { PersonalDefaults } from '@/lib/workspace-defaults/defaults'

type Routing = NonNullable<PersonalDefaults['chat']>['routing']

function RoutingFields({ routing }: { routing?: Routing }) {
  const [delegate, setDelegate] = useState(routing?.delegate ?? false)
  return (
    <>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox name="autoRoute" value="true" defaultChecked={routing?.autoRoute ?? false} />
        Automatically route known short tasks
      </label>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          name="delegate"
          value="true"
          checked={delegate}
          onCheckedChange={next => setDelegate(next === true)}
        />
        Delegate read-only subtasks
      </label>
      {delegate && (
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          Maximum Chat workers
          <NativeSelect name="maxWorkers" defaultValue={routing?.maxWorkers ?? 1}>
            <option value="1">1</option>
            <option value="2">2</option>
          </NativeSelect>
        </label>
      )}
    </>
  )
}

function SecondaryModel({ routing, list }: { routing?: Routing; list?: string }) {
  const [model, setModel] = useState(routing?.secondaryModel ?? '')
  return (
    <>
      <label className="grid min-w-0 gap-1 text-sm font-medium">
        Secondary Chat model
        <Input
          name="secondaryModel"
          placeholder="Optional, same provider"
          list={list}
          maxLength={256}
          value={model}
          onChange={event => setModel(event.target.value)}
        />
      </label>
      {model.trim() && <RoutingFields key={model} routing={routing?.secondaryModel === model ? routing : undefined} />}
    </>
  )
}

type ProviderProps = {
  mode: 'Chat' | 'Journey'
  initial: PersonalDefaults['chat'] | PersonalDefaults['journey']
  fallback: string
}

function ProviderFields({ mode, initial, fallback }: ProviderProps) {
  const [choice, setChoice] = useState(initial)
  const provider = choice?.provider
  const chat = mode === 'Chat'
  const field = chat ? 'chat' : 'journey'
  return (
    <>
      <label className="grid min-w-0 gap-1 text-sm font-medium">
        {mode} provider
        <NativeSelect
          name={field + 'Provider'}
          value={provider ?? ''}
          onChange={event => {
            const next = managedWorkerProviderSchema.safeParse(event.target.value)
            setChoice(next.success ? { provider: next.data } : undefined)
          }}
        >
          <option value="">{fallback}</option>
          {managedWorkerProviders
            .filter(key => !chat || key !== 'CODEX')
            .map(key => (
              <option key={key} value={key}>
                {managedWorkerProviderLabels[key]}
              </option>
            ))}
        </NativeSelect>
      </label>
      {choice && <ModelFields key={choice.provider} mode={mode} choice={choice} />}
    </>
  )
}

type ChoiceProps = { mode: ProviderProps['mode']; choice: NonNullable<ProviderProps['initial']> }

function EffortField({ mode, choice }: ChoiceProps) {
  if (choice.provider === 'CURSOR') return null
  return (
    <label className="grid min-w-0 gap-1 text-sm font-medium">
      {mode} reasoning effort
      <NativeSelect name={mode === 'Chat' ? 'chatEffort' : 'journeyEffort'} defaultValue={choice.effort ?? ''}>
        <option value="">Provider default</option>
        {managedWorkerEfforts.map(level => (
          <option key={level} value={level}>
            {level[0].toUpperCase() + level.slice(1)}
          </option>
        ))}
      </NativeSelect>
    </label>
  )
}

function ModelFields({ mode, choice }: ChoiceProps) {
  const provider = choice.provider
  const chat = mode === 'Chat'
  const field = chat ? 'chat' : 'journey'
  const listId = useId()
  const models: readonly ManagedWorkerModelOption[] =
    provider === 'CHATGPT' ? chatReplyModels : managedWorkerOptions[provider]
  const list = models.length ? listId : undefined
  return (
    <>
      <label key={provider} className="grid min-w-0 gap-1 text-sm font-medium">
        {mode} model
        <Input
          aria-label={mode + ' model'}
          name={field + 'Model'}
          list={list}
          maxLength={256}
          defaultValue={choice.model ?? ''}
          placeholder={chat ? 'Exact model ID' : 'Provider default if blank'}
        />
        {list && (
          <datalist id={list}>
            {models.map(model => (
              <option key={model.value} value={model.value}>
                {model.label}
              </option>
            ))}
          </datalist>
        )}
      </label>
      <EffortField mode={mode} choice={choice} />
      {chat && (
        <SecondaryModel
          key={provider + 'Route'}
          list={list}
          routing={'routing' in choice ? choice.routing : undefined}
        />
      )}
    </>
  )
}

export function AiDefaults({
  value,
  project,
  nativeReview,
}: {
  value: PersonalDefaults
  project: boolean
  nativeReview?: boolean
}) {
  const fallback = project ? 'Inherit personal default' : 'Use existing default'
  return (
    <>
      {project && (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Choosing a provider replaces its entire personal setup, including model, effort and routing.
        </p>
      )}
      <ProviderFields mode="Chat" initial={value.chat} fallback={fallback} />
      <p className="text-xs text-muted-foreground sm:col-span-2">
        <strong>Lookup mode: Local.</strong> Adding a question shares a limited summary with the selected agent. Routing
        and delegation start off. Secondary requests may use provider quota.
      </p>
      <ProviderFields mode="Journey" initial={value.journey} fallback={fallback} />
      {nativeReview ? (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Native Journeys ask at each step. Review scenarios and grant run permission separately.
        </p>
      ) : (
        <>
          <label className="grid min-w-0 gap-1 text-sm font-medium">
            Journey autonomy
            <NativeSelect name="autonomy" defaultValue={value.autonomy ?? ''}>
              <option value="">{project ? fallback : 'Ask at each step (default)'}</option>
              <option value="ASK">{journeyAutonomyOptions.ASK.label}</option>
              <option value="BALANCED">{journeyAutonomyOptions.BALANCED.label}</option>
            </NativeSelect>
          </label>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Ask before changes runs tests automatically. Choose Full autonomy explicitly for an individual Journey.
          </p>
        </>
      )}
    </>
  )
}

export function readAiDefaults(value: (name: string) => string | undefined) {
  const chatProvider = value('chatProvider')
  const journeyProvider = value('journeyProvider')
  const secondary = value('secondaryModel')
  if (chatProvider && !value('chatModel')) throw new Error('Enter a Chat model ID for the selected provider.')
  if (secondary && secondary === value('chatModel')) throw new Error('Choose a different secondary Chat model.')
  return {
    chat: chatProvider
      ? {
          provider: chatProvider,
          model: value('chatModel'),
          effort: value('chatEffort'),
          routing: secondary
            ? {
                secondaryModel: secondary,
                autoRoute: value('autoRoute') === 'true',
                delegate: value('delegate') === 'true',
                maxWorkers: Number(value('maxWorkers') ?? 1),
              }
            : undefined,
        }
      : undefined,
    journey: journeyProvider
      ? { provider: journeyProvider, model: value('journeyModel'), effort: value('journeyEffort') }
      : undefined,
    autonomy: value('autonomy'),
  }
}
