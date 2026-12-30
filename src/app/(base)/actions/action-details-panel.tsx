import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ActionField } from './action-field'
import {
  reconcileNamedInputs,
  updateStepInputType,
  type DraftDefinition,
} from '@/lib/step-definition/action-draft-definition'
import { ExecutionSettings } from './step-definition-execution-settings'
import type { ActionDraft } from './use-action-draft'

type InputType = DraftDefinition['inputs'][number]['type']

const inputTypes: Record<InputType, string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  locator: 'Element on the page',
  json: 'JSON data',
  'environment-ref': 'Environment',
  'stored-value-ref': 'Saved value',
  'artifact-ref': 'File from a run',
  'reviewed-extension-ref': 'Another action’s code',
}
const kinds = { Then: 'It checks something', When: 'It does something' }

function InputRow({ draft, input }: { draft: ActionDraft; input: DraftDefinition['inputs'][number] }) {
  const describe = (description: string) =>
    draft.change(current => ({
      ...current,
      inputs: current.inputs.map(item => (item.name === input.name ? { ...item, description } : item)),
    }))
  return (
    <div className="grid items-center gap-2 sm:grid-cols-[minmax(6rem,10rem)_11rem_minmax(0,1fr)]">
      <span className="min-w-0 truncate text-sm font-medium" title={input.name}>
        {input.name}
      </span>
      <Select
        items={inputTypes}
        value={input.type}
        onValueChange={type => draft.change(current => updateStepInputType(current, input.name, type as InputType))}
      >
        <SelectTrigger aria-label={`Type of ${input.name}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(inputTypes).map(([type, label]) => (
            <SelectItem key={type} value={type}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        aria-label={`What ${input.name} is for`}
        placeholder="What it’s for (optional)"
        value={input.description}
        onChange={event => describe(event.target.value)}
      />
    </div>
  )
}

/** The words people see in a test: the sentence, what kind of action it is and what its inputs are. */
export function ActionDetailsPanel({ draft }: { draft: ActionDraft }) {
  const { definition, problem } = draft
  const kind = definition.human.keywordCompatibility[0] === 'Then' ? 'Then' : 'When'
  return (
    <fieldset disabled={Boolean(draft.work)} className="max-w-3xl space-y-5">
      <ActionField label="How it reads in a test">
        <Input
          aria-invalid={Boolean(problem)}
          placeholder="the price of {product} should be {price}"
          value={definition.human.signature}
          onChange={event => {
            const signature = event.target.value
            draft.change(current => reconcileNamedInputs(current, signature))
          }}
        />
        {problem ? (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Put anything that changes from test to test in curly brackets. Each published version needs its own
            sentence.
          </p>
        )}
      </ActionField>
      <ActionField label="What kind of action is it?">
        <Select
          items={kinds}
          value={kind}
          onValueChange={value =>
            draft.change(current => ({
              ...current,
              human: { ...current.human, keywordCompatibility: [value as 'Then' | 'When'] },
            }))
          }
        >
          <SelectTrigger aria-label="What kind of action is it?">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(kinds).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ActionField>
      <ActionField label="What it does">
        <Textarea
          className="min-h-20"
          placeholder="Say what it’s for and when to use it. People and agents see this when they pick an action."
          value={definition.intent.description}
          onChange={event => {
            const description = event.target.value
            draft.change(current => ({ ...current, intent: { ...current.intent, description } }))
          }}
        />
      </ActionField>
      <section aria-labelledby="action-inputs-heading" className="space-y-2.5">
        <h3 id="action-inputs-heading" className="text-sm font-medium">
          Inputs
        </h3>
        {definition.inputs.map(input => (
          <InputRow key={input.name} draft={draft} input={input} />
        ))}
        {!definition.inputs.length && (
          <p className="text-sm text-muted-foreground">
            None yet. Names in curly brackets in the sentence show up here.
          </p>
        )}
      </section>
      <ExecutionSettings
        definition={definition}
        patchDefinition={patch => draft.change(current => ({ ...current, ...patch }))}
        setDefinition={draft.change}
      />
    </fieldset>
  )
}
