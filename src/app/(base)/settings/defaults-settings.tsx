'use client'

import { useState, useTransition, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import {
  personalDefaultsSchema,
  projectDefaultsSchema,
  type PersonalDefaults,
  type ProjectDefaults,
} from '@/lib/workspace-defaults/defaults'
import { updatePersonalDefaults, updateProjectDefaults } from './defaults-actions'

type SettingsProps = {
  personal: PersonalDefaults
  project?: { id: string; name: string; defaults: ProjectDefaults; environments: { id: string; name: string }[] }
}
type Option = [string, string]
const providers: Option[] = [
  ['CHATGPT', 'ChatGPT'],
  ['CLAUDE_CODE', 'Claude Code'],
  ['CURSOR', 'Grok Build'],
]
const efforts: Option[] = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
]
const inherit: Option = ['', 'Use existing default']
const browsers: Option[] = [
  ['CHROMIUM', 'Chromium'],
  ['FIREFOX', 'Firefox'],
  ['WEBKIT', 'WebKit'],
]
const autonomyOptions: Option[] = [
  ['ASK', 'Ask at each step'],
  ['BALANCED', 'Ask before changes'],
]

function SelectField({
  label,
  name,
  value,
  options,
  fallback = inherit,
}: {
  label: string
  name: string
  value?: string | number
  options: Option[]
  fallback?: Option
}) {
  const list = [fallback, ...options]
  return (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <NativeSelect name={name} defaultValue={value ?? ''} aria-label={label}>
        {value !== undefined && value !== '' && !list.some(([key]) => key === String(value)) && (
          <option value={value}>Unavailable ({value})</option>
        )}
        {list.map(([key, title]) => (
          <option value={key} key={key}>
            {title}
          </option>
        ))}
      </NativeSelect>
    </label>
  )
}
function TextField({
  label,
  name,
  value,
  placeholder,
  type = 'text',
}: {
  label: string
  name: string
  value?: string | number
  placeholder?: string
  type?: 'text' | 'number'
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <Input
        name={name}
        type={type}
        defaultValue={value ?? ''}
        placeholder={placeholder}
        min={type === 'number' ? 1 : undefined}
        max={type === 'number' ? 32 : undefined}
      />
    </label>
  )
}
function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-3 border-t border-border pt-4">
      <legend className="px-0 text-sm font-semibold">{title}</legend>
      {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  )
}

function SharedFields({ value, project }: { value: PersonalDefaults; project: boolean }) {
  const [route, setRoute] = useState(value.chat?.routing?.autoRoute ?? false)
  const [delegate, setDelegate] = useState(value.chat?.routing?.delegate ?? false)
  const fallback: Option = ['', project ? 'Inherit personal default' : 'Use existing default']
  return (
    <>
      <Group
        title="AI & agents"
        hint="Models are selected only for new work. Their availability is checked by the composer. Saving preferences does not connect to a provider, start a request, or approve an action."
      >
        <SelectField
          label="Chat provider"
          name="chatProvider"
          value={value.chat?.provider}
          options={providers}
          fallback={fallback}
        />
        <TextField label="Chat model" name="chatModel" value={value.chat?.model} placeholder="Exact model ID" />
        <SelectField
          label="Chat reasoning effort"
          name="chatEffort"
          value={value.chat?.effort}
          options={efforts}
          fallback={fallback}
        />
        <TextField
          label="Secondary Chat model"
          name="secondaryModel"
          value={value.chat?.routing?.secondaryModel}
          placeholder="Optional, same provider"
        />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={route} onCheckedChange={checked => setRoute(checked === true)} /> Automatically route known
          short tasks
          <input type="hidden" name="autoRoute" value={String(route)} />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={delegate} onCheckedChange={checked => setDelegate(checked === true)} /> Delegate read-only
          subtasks
          <input type="hidden" name="delegate" value={String(delegate)} />
        </label>
        <SelectField
          label="Maximum Chat workers"
          name="maxWorkers"
          value={value.chat?.routing?.maxWorkers ?? 1}
          options={[
            ['1', '1'],
            ['2', '2'],
          ]}
          fallback={['', '1 (default)']}
        />
        <div className="rounded-lg border border-border px-3 py-2 text-sm">
          <span className="font-medium">Lookup mode: Local</span>
          <p className="text-xs text-muted-foreground">
            Commands look up data locally; adding a question may share a limited summary with the selected agent.
          </p>
        </div>
        <SelectField
          label="Journey provider"
          name="journeyProvider"
          value={value.journey?.provider}
          options={[...providers, ['CODEX', 'Codex']]}
          fallback={fallback}
        />
        <TextField
          label="Journey model"
          name="journeyModel"
          value={value.journey?.model}
          placeholder="Provider default if blank"
        />
        <SelectField
          label="Journey reasoning effort"
          name="journeyEffort"
          value={value.journey?.effort}
          options={efforts}
          fallback={fallback}
        />
        <SelectField
          label="Journey autonomy"
          name="autonomy"
          value={value.autonomy}
          options={autonomyOptions}
          fallback={fallback}
        />
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Full autonomy is never a saved default. Choose it explicitly on an individual Journey. Routing and delegation
          are off until explicitly enabled; secondary requests may use provider quota.
        </p>
      </Group>
      <Group
        title="Execution"
        hint="Defaults populate the editable form for new runs. Existing runs and their recorded engine/environment are unchanged."
      >
        <SelectField label="Browser" name="browser" value={value.browser} options={browsers} fallback={fallback} />
        <TextField
          label="Test workers (1–32)"
          name="workers"
          type="number"
          value={value.workers}
          placeholder={project ? 'Inherit personal default' : '1'}
        />
        <SelectField
          label="Test selection"
          name="selection"
          value={value.selection}
          options={[
            ['tags', 'Tags'],
            ['testSuites', 'Test suites'],
          ]}
          fallback={fallback}
        />
        <TextField
          label="Run naming convention"
          name="runNamePattern"
          value={value.runNamePattern}
          placeholder="{project} {date} {time}"
        />
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Naming tokens: {'{project}'}, {'{date}'}, {'{time}'}. All values remain editable before creating a run.
        </p>
      </Group>
    </>
  )
}

function readForm(form: HTMLFormElement, isProject: boolean): unknown {
  const data = new FormData(form)
  const value = (name: string) => String(data.get(name) ?? '').trim() || undefined
  const chatProvider = value('chatProvider')
  const journeyProvider = value('journeyProvider')
  const secondary = value('secondaryModel')
  const isRouting = value('autoRoute') === 'true' || value('delegate') === 'true'
  if (isRouting && (!secondary || !chatProvider))
    throw new Error('Choose a primary and secondary Chat model before enabling routing or delegation.')
  if (!chatProvider && (value('chatModel') || value('chatEffort') || secondary))
    throw new Error('Choose a Chat provider first.')
  if (!journeyProvider && (value('journeyModel') || value('journeyEffort')))
    throw new Error('Choose a Journey provider first.')
  const values: Record<string, unknown> = {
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
    browser: value('browser'),
    workers: value('workers') ? Number(value('workers')) : undefined,
    selection: value('selection'),
    runNamePattern: value('runNamePattern'),
  }
  const fields = isProject
    ? [
        'environmentId',
        'journeyExplorationEnvironmentId',
        'journeyExecutionEnvironmentId',
        'actionTrialEnvironmentId',
        'locatorPickerEnvironmentId',
      ]
    : ['newProjectEngine', 'landing', 'scenarioEditor', 'reviewGrouping', 'reviewView', 'reportView']
  for (const key of fields) values[key] = value(key)
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined))
}

function PreferenceForm({ personal, project }: SettingsProps) {
  const value = project?.defaults ?? personal
  const [notice, setNotice] = useState('')
  const [pending, startTransition] = useTransition()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNotice('')
    let input: unknown
    try {
      input = readForm(event.currentTarget, !!project)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Review your choices.')
      return
    }
    const parsed = (project ? projectDefaultsSchema : personalDefaultsSchema).safeParse(input)
    if (!parsed.success) {
      setNotice(
        'Review provider/model, reasoning effort, worker count and naming convention. Settings were not changed.',
      )
      return
    }
    startTransition(async () => {
      const result = project
        ? await updateProjectDefaults(project.id, parsed.data)
        : await updatePersonalDefaults(parsed.data)
      setNotice(result.success ? 'Defaults saved.' : result.error)
    })
  }
  const envOptions: Option[] = project?.environments.map(({ id, name }) => [id, name]) ?? []
  return (
    <form
      aria-label={project ? `Defaults for ${project.name}` : 'Personal defaults'}
      onSubmit={submit}
      className="app-surface min-w-0 space-y-5 rounded-xl p-4"
    >
      <div>
        <h2 className="font-semibold">{project ? `Defaults for ${project.name}` : 'Personal defaults'}</h2>
        <p className="text-xs text-muted-foreground">
          {project
            ? 'Project defaults override personal values. Blank means inherit. You can override a default in each operation.'
            : 'Applies to new work unless overridden by the selected project or operation.'}
        </p>
      </div>
      <fieldset disabled={pending} className="min-w-0 space-y-5">
        <SharedFields value={value} project={!!project} />
        {project ? (
          <Group
            title="Project environments"
            hint="Only active environments of this project are offered. A Journey still requires its own reviewed scope."
          >
            {(
              [
                ['environmentId', 'Default environment'],
                ['journeyExplorationEnvironmentId', 'Journey exploration'],
                ['journeyExecutionEnvironmentId', 'Journey execution'],
                ['actionTrialEnvironmentId', 'Action trials'],
                ['locatorPickerEnvironmentId', 'Locator picker'],
              ] as const
            ).map(([field, label]) => (
              <SelectField
                key={field}
                name={field}
                label={label}
                value={project.defaults[field]}
                options={envOptions}
                fallback={['', field === 'environmentId' ? 'No preference' : 'Use project default']}
              />
            ))}
          </Group>
        ) : (
          <Group title="Workspace & authoring" hint="Display and editing preferences are local to this installation.">
            <SelectField
              label="New project engine"
              name="newProjectEngine"
              value={personal.newProjectEngine}
              options={[['PLAYWRIGHT', 'Playwright']]}
            />
            <SelectField
              label="Workspace landing"
              name="landing"
              value={personal.landing}
              options={[
                ['chat', 'Chat'],
                ['journey', 'Journey'],
              ]}
            />
            <SelectField
              label="Scenario editor"
              name="scenarioEditor"
              value={personal.scenarioEditor}
              options={[
                ['graph', 'Graph'],
                ['linear', 'Linear list'],
              ]}
            />
            <SelectField
              label="Code review grouping"
              name="reviewGrouping"
              value={personal.reviewGrouping}
              options={[
                ['scenario', 'By scenario'],
                ['file', 'By file'],
              ]}
            />
            <SelectField
              label="Code review changes"
              name="reviewView"
              value={personal.reviewView}
              options={[
                ['working', 'Working tree'],
                ['staged', 'Staged'],
              ]}
            />
            <SelectField
              label="Report opening"
              name="reportView"
              value={personal.reportView}
              options={[
                ['overview', 'Overview'],
                ['detail', 'Detailed evidence'],
              ]}
            />
          </Group>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : project ? 'Save project defaults' : 'Save personal defaults'}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      </div>
    </form>
  )
}

export function DefaultsSettings({ personal, project }: SettingsProps) {
  return (
    <div className="space-y-4">
      <PreferenceForm personal={personal} />
      {project && <PreferenceForm key={project.id} personal={personal} project={project} />}
    </div>
  )
}
