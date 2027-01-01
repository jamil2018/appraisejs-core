'use client'

import { useState, useTransition, type FormEvent, type ReactNode } from 'react'
import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Input } from '@/components/ui/input'
import { AiDefaults, readAiDefaults } from './ai-defaults'
import {
  nativePersonalDefaultsSchema,
  personalDefaultsSchema,
  projectDefaultsSchema,
  type PersonalDefaults,
  type ProjectDefaults,
} from '@/lib/workspace-defaults/defaults'
import { updatePersonalDefaults, updateProjectDefaults } from './defaults-actions'

type SettingsProps = {
  nativeReview?: boolean
  personal: PersonalDefaults
  project?: {
    id: string
    name: string
    defaults: ProjectDefaults
    environments: { id: string; name: string; explorable: boolean }[]
  }
}
type Option = [string, string]
const inherit: Option = ['', 'Use existing default']
const browsers: Option[] = [
  ['CHROMIUM', 'Chromium'],
  ['FIREFOX', 'Firefox'],
  ['WEBKIT', 'WebKit'],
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
    <label className="grid min-w-0 gap-1 text-sm">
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
function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <EvidenceDisclosure title={title}>
      {hint && <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">{children}</div>
    </EvidenceDisclosure>
  )
}

function SharedFields({
  value,
  project,
  nativeReview,
}: {
  value: PersonalDefaults
  project: boolean
  nativeReview?: boolean
}) {
  const fallback: Option = ['', project ? 'Inherit personal default' : 'Use existing default']
  return (
    <>
      <Group
        title="AI & agents"
        hint="Models are selected only for new work. Their availability is checked by the composer. Saving preferences does not connect to a provider, start a request, or approve an action."
      >
        <AiDefaults value={value} project={project} nativeReview={nativeReview} />
      </Group>
      <Group
        title="Execution"
        hint="Choose defaults for new runs. This runner uses one test worker. Existing runs keep their recorded settings."
      >
        {nativeReview ? (
          <p className="text-sm">
            Native runs use Chromium.
            <input type="hidden" name="browser" value={value.browser ?? ''} />
          </p>
        ) : (
          <SelectField label="Browser" name="browser" value={value.browser} options={browsers} fallback={fallback} />
        )}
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
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          Run naming convention
          <Input
            name="runNamePattern"
            defaultValue={value.runNamePattern ?? ''}
            placeholder="{project} {date} {time}"
            maxLength={100}
          />
        </label>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Use {'{project}'}, {'{date}'} and {'{time}'} in run names. Dates and times use UTC.
        </p>
      </Group>
    </>
  )
}

function readForm(form: HTMLFormElement, isProject: boolean): unknown {
  const data = new FormData(form)
  const value = (name: string) => String(data.get(name) ?? '').trim() || undefined
  const values: Record<string, unknown> = {
    ...readAiDefaults(value),
    browser: value('browser'),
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

function PreferenceForm({ personal, project, nativeReview }: SettingsProps) {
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
    const parsed = (
      project ? projectDefaultsSchema : nativeReview ? nativePersonalDefaultsSchema : personalDefaultsSchema
    ).safeParse(input)
    if (!parsed.success) {
      setNotice('Review provider/model, reasoning effort and naming convention. Settings were not changed.')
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
      onChange={() => setNotice('')}
      className="app-surface min-w-0 space-y-5 rounded-xl p-4"
    >
      <div>
        <h2 className="font-semibold">{project ? `Defaults for ${project.name}` : 'Personal defaults'}</h2>
        <p className="text-xs text-muted-foreground">
          {project
            ? 'Project defaults override personal values. Leave a group of provider choices blank to inherit it. You can change defaults for one operation.'
            : 'Applies to new work unless overridden by the selected project or operation.'}
        </p>
      </div>
      <fieldset disabled={pending} className="min-w-0 space-y-2">
        <SharedFields nativeReview={nativeReview} value={value} project={!!project} />
        {project ? (
          <Group
            title="Project environments"
            hint="Only active environments appear here. Exploration requires a supported URL. Journey execution preferences apply only within the reviewed scope."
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
                options={
                  field === 'journeyExplorationEnvironmentId'
                    ? project.environments.filter(row => row.explorable).map(({ id, name }) => [id, name])
                    : envOptions
                }
                fallback={['', field === 'environmentId' ? 'No preference' : 'Use project default']}
              />
            ))}
          </Group>
        ) : (
          <Group title="Workspace & authoring" hint="Display and editing preferences are local to this installation.">
            <SelectField
              label="New project engine"
              name="newProjectEngine"
              value={nativeReview || personal.newProjectEngine === 'PLAYWRIGHT' ? personal.newProjectEngine : undefined}
              options={
                nativeReview
                  ? [
                      ['PLAYWRIGHT', 'Playwright'],
                      ['SELENIUM', 'Selenium WebDriver'],
                    ]
                  : [['PLAYWRIGHT', 'Playwright']]
              }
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

export function DefaultsSettings({ personal, project, nativeReview }: SettingsProps) {
  return (
    <div className="space-y-4">
      <PreferenceForm nativeReview={nativeReview} personal={personal} />
      {project && <PreferenceForm nativeReview={nativeReview} key={project.id} personal={personal} project={project} />}
    </div>
  )
}
