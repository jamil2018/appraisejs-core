import {
  BadgeCheck,
  Braces,
  CircleSlash,
  Crosshair,
  Hash,
  ListTree,
  MousePointerClick,
  Plus,
  ToggleLeft,
  Type,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  editParameter,
  editReturnField,
  newParameter,
  withFunctionSignature,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'
import { ActionField } from './action-field'
import { ExecutionSettings } from './step-definition-execution-settings'
import type { ActionDraft } from './use-action-draft'

type Parameter = DraftDefinition['inputs'][number]
type Output = DraftDefinition['outputs'][number]

type Choice = { value: string; label: string; icon: LucideIcon; color: string }
const behaviors: Choice[] = [
  { value: 'When', label: 'Action', icon: MousePointerClick, color: 'text-info' },
  { value: 'Then', label: 'Assertion', icon: BadgeCheck, color: 'text-success' },
]
const types: Choice[] = [
  { value: 'string', label: 'string', icon: Type, color: 'text-success' },
  { value: 'number', label: 'number', icon: Hash, color: 'text-info' },
  { value: 'boolean', label: 'boolean', icon: ToggleLeft, color: 'text-violet-300 [.light_&]:text-violet-700' },
  { value: 'json', label: 'json', icon: Braces, color: 'text-warning' },
  { value: 'locator', label: 'locator', icon: Crosshair, color: 'text-info' },
]
const noResult: Choice = { value: 'void', label: 'void (no value)', icon: CircleSlash, color: 'text-muted-foreground' }

function DefinitionSelect({
  id,
  label,
  value,
  options = types,
  onChange,
  disabled,
}: {
  id?: string
  label?: string
  value: string
  options?: Choice[]
  onChange: (value: string) => void
  disabled: boolean
}) {
  // Existing definitions can use other contract types. Keep the current value selectable.
  const match = options.find(option => option.value === value)
  const selected = match ?? { value, label: value, icon: Braces, color: 'text-muted-foreground' }
  const items = match ? options : [selected, ...options]
  const content = ({ icon: Icon, color, label }: Choice) => (
    <span className="flex min-w-0 items-center gap-2">
      <Icon className={'size-4 shrink-0 ' + color} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  )
  return (
    <Select items={items} value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={label} className="min-w-0 gap-1 px-2.5">
        <SelectValue>{() => content(selected)}</SelectValue>
      </SelectTrigger>
      <SelectContent className="min-w-[max(10rem,var(--anchor-width))]">
        {items.map(item => (
          <SelectItem key={item.value} value={item.value}>
            {content(item)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ParameterRow({ draft, input, index }: { draft: ActionDraft; input: Parameter; index: number }) {
  const set = (next: Parameter | null) => draft.change(current => editParameter(current, index, next))
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_8rem_auto] items-center gap-2 rounded-lg border border-border p-2 [@container(min-width:37rem)]:grid-cols-[minmax(5rem,1fr)_8rem_minmax(6rem,1.25fr)_auto_auto]">
      <Input
        aria-label={'Parameter ' + (index + 1) + ' name'}
        maxLength={200}
        placeholder="Parameter name"
        value={input.name}
        onChange={event => set({ ...input, name: event.target.value, label: event.target.value })}
      />
      <DefinitionSelect
        disabled={Boolean(draft.work)}
        options={draft.seleniumBrowser ? types.filter(type => type.value !== 'json') : types}
        label={'Type of ' + input.name}
        value={input.type}
        onChange={value =>
          set({
            ...newParameter(input.name, value as Parameter['type']),
            required: input.required,
            description: input.description,
            label: input.label,
            aliases: input.aliases,
          })
        }
      />
      <Input
        className="col-span-2 row-start-2 [@container(min-width:26rem)]:col-span-1 [@container(min-width:37rem)]:col-auto [@container(min-width:37rem)]:row-auto"
        aria-label={'Description of ' + input.name}
        maxLength={1000}
        placeholder="Description (optional)"
        value={input.description}
        onChange={event => set({ ...input, description: event.target.value })}
      />
      <label className="col-span-2 flex cursor-pointer items-center gap-2 px-1 text-sm [@container(min-width:26rem)]:col-span-1 [@container(min-width:37rem)]:col-auto">
        <Checkbox
          disabled={Boolean(draft.work)}
          checked={input.required}
          onCheckedChange={checked => set({ ...input, required: checked === true })}
        />
        Required
      </label>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="col-start-3 row-start-1 [@container(min-width:37rem)]:col-auto [@container(min-width:37rem)]:row-auto"
        aria-label={'Remove parameter ' + input.name}
        onClick={() => set(null)}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

function Parameters({ draft }: { draft: ActionDraft }) {
  const { inputs } = draft.definition
  const add = () => {
    let next = inputs.length + 1
    while (inputs.some(input => input.name === 'param' + next)) next++
    draft.change(current => editParameter(current, inputs.length, newParameter('param' + next)))
  }
  return (
    <section
      aria-labelledby="action-inputs-heading"
      className="space-y-3 border-t border-border pt-4 [container-type:inline-size]"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id="action-inputs-heading" className="flex items-center gap-2 text-sm font-semibold">
          <ListTree className="size-4 text-info" aria-hidden="true" />
          Parameters
        </h3>
        <Button type="button" size="sm" variant="outline" onClick={add} disabled={inputs.length >= 30}>
          <Plus aria-hidden="true" />
          Add parameter
        </Button>
      </div>
      {inputs.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No parameters yet. Add one for each value that can change between tests.
        </p>
      )}
      {inputs.map((input, index) => (
        <ParameterRow key={index} draft={draft} input={input} index={index} />
      ))}
    </section>
  )
}

function ReturnFields({ draft }: { draft: ActionDraft }) {
  const { outputs } = draft.definition
  const choices = draft.seleniumBrowser ? [noResult] : outputs.length <= 1 ? [noResult, ...types] : types
  const canAdd = !draft.seleniumBrowser && outputs.length < 20
  const locked = Boolean(draft.work) || (draft.seleniumBrowser && !outputs.length)
  const label = (field: string, index: number) => (index ? field + ' ' + (index + 1) : field)
  const set = (index: number, value: Output | null) => draft.change(current => editReturnField(current, index, value))
  return (
    <section aria-label="Return values" className="space-y-2 border-t border-border pt-4">
      {draft.seleniumBrowser && (
        <p className="text-sm text-muted-foreground">
          Selenium browser actions return void. For typed results, choose Node.js under Runs in.
        </p>
      )}
      {(outputs.length ? outputs : [undefined]).map((output, index) => (
        <div key={index} className="flex flex-wrap items-end gap-3 [&>div:first-child]:min-w-44">
          <ActionField label={label('Return type', index)}>
            <DefinitionSelect
              disabled={locked}
              options={choices}
              value={output?.type ?? 'void'}
              onChange={type => {
                set(
                  index,
                  type === 'void'
                    ? null
                    : {
                        name: 'result',
                        description: 'The function result.',
                        storable: false,
                        ...output,
                        type: type as Output['type'],
                      },
                )
              }}
            />
          </ActionField>
          {output && (
            <>
              <ActionField label={label('Return field', index)}>
                <Input
                  value={output.name}
                  maxLength={200}
                  onChange={event => set(index, { ...output, name: event.target.value })}
                />
              </ActionField>
              {outputs.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={'Remove return field ' + output.name}
                  onClick={() => set(index, null)}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
              {canAdd && index === outputs.length - 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    set(outputs.length, {
                      name: 'result' + (outputs.length + 1),
                      type: 'string',
                      description: 'The function result.',
                      storable: false,
                    })
                  }
                >
                  <Plus aria-hidden="true" />
                  Add return field
                </Button>
              )}
            </>
          )}
        </div>
      ))}
      {outputs.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Return an object with these fields from the handler. Native scenarios currently support only void custom
          actions.
        </p>
      )}
    </section>
  )
}

export function ActionDetailsPanel({ draft, focusName }: { draft: ActionDraft; focusName: boolean }) {
  const { definition, problem } = draft
  return (
    <fieldset disabled={Boolean(draft.work)} className="min-w-0 space-y-5 p-4 sm:p-5">
      <h2 className="flex items-center gap-2.5 font-semibold">
        <span className="grid size-9 place-items-center rounded-xl bg-info/10 text-info ring-1 ring-inset ring-info/20">
          <Braces aria-hidden="true" className="size-5" />
        </span>
        Function details
      </h2>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <ActionField label="Function name">
          <Input
            autoFocus={focusName}
            maxLength={200}
            placeholder="checkProductPrice"
            className="font-mono"
            value={definition.intent.title}
            onChange={event => {
              const title = event.target.value
              draft.change(current => withFunctionSignature({ ...current, intent: { ...current.intent, title } }))
            }}
          />
        </ActionField>
        <ActionField label="Behavior">
          <DefinitionSelect
            disabled={Boolean(draft.work)}
            options={behaviors}
            value={definition.human.keywordCompatibility[0] === 'Then' ? 'Then' : 'When'}
            onChange={keyword => {
              if (keyword !== 'When' && keyword !== 'Then') return
              draft.change(current => ({ ...current, human: { ...current.human, keywordCompatibility: [keyword] } }))
            }}
          />
        </ActionField>
        <ActionField label="Description" wide>
          <Textarea
            className="min-h-16"
            maxLength={2000}
            placeholder="What does this function do?"
            value={definition.intent.description}
            onChange={event => {
              const description = event.target.value
              draft.change(current => ({ ...current, intent: { ...current.intent, description } }))
            }}
          />
        </ActionField>
      </div>
      <Parameters draft={draft} />
      <ReturnFields draft={draft} />
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      <ExecutionSettings
        definition={definition}
        patchDefinition={patch => draft.change(current => ({ ...current, ...patch }))}
        setDefinition={draft.change}
      />
    </fieldset>
  )
}
