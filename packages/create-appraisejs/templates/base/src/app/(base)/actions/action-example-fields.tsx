import { useEffect, useEffectEvent, useId, useState } from 'react'
import { Plus, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { DraftDefinition } from '@/lib/step-definition/action-draft-definition'
import type { ActionDraft } from './use-action-draft'

type Example = DraftDefinition['agent']['examples'][number]
type ExampleValue = Example['inputs'][string]
type ActionInput = DraftDefinition['inputs'][number]
type FieldProps = { id: string; value: ExampleValue; onChange: (value: ExampleValue) => void }

const MAX_EXAMPLES = 20

function YesNoField({ id, onChange, value }: FieldProps) {
  const items = { true: 'Yes', false: 'No' }
  return (
    <Select items={items} value={String(value)} onValueChange={next => onChange(next === 'true')}>
      <SelectTrigger id={id} className="w-24">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="true">{items.true}</SelectItem>
        <SelectItem value="false">{items.false}</SelectItem>
      </SelectContent>
    </Select>
  )
}

function JsonField({
  id,
  onChange,
  onValidity,
  value,
}: FieldProps & { onValidity: (key: string, valid: boolean) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2))
  const [invalid, setInvalid] = useState(false)
  const forget = useEffectEvent(() => onValidity(id, true))
  useEffect(() => () => forget(), [])
  const update = (next: string) => {
    setText(next)
    let parsed: ExampleValue
    try {
      parsed = JSON.parse(next) as ExampleValue
    } catch {
      setInvalid(true)
      onValidity(id, false)
      return
    }
    setInvalid(false)
    onValidity(id, true)
    onChange(parsed)
  }
  return (
    <div className="min-w-0 flex-1 basis-60 space-y-1">
      <Textarea
        id={id}
        aria-invalid={invalid}
        className="min-h-16 font-mono text-xs"
        value={text}
        onChange={event => update(event.target.value)}
      />
      {invalid && (
        <p role="alert" className="text-xs text-danger">
          This isn’t valid JSON yet.
        </p>
      )}
    </div>
  )
}

function ExampleField({
  draft,
  index,
  input,
  value,
}: {
  draft: ActionDraft
  index: number
  input: ActionInput
  value: ExampleValue
}) {
  const id = useId()
  const onChange = (next: ExampleValue) =>
    draft.change(current => ({
      ...current,
      agent: {
        ...current.agent,
        examples: current.agent.examples.map((example, position) =>
          position === index ? { ...example, inputs: { ...example.inputs, [input.name]: next } } : example,
        ),
      },
    }))
  const control = () => {
    if (input.type === 'boolean') return <YesNoField id={id} value={value} onChange={onChange} />
    if (input.type === 'json')
      return <JsonField id={id} value={value} onChange={onChange} onValidity={draft.setExampleValidity} />
    const number = input.type === 'number'
    return (
      <Input
        id={id}
        className={number ? 'w-28' : 'w-44'}
        type={number ? 'number' : 'text'}
        step={number ? 'any' : undefined}
        value={typeof value === 'string' || typeof value === 'number' ? value : ''}
        onChange={event => onChange(number ? Number(event.target.value) : event.target.value)}
      />
    )
  }
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Label htmlFor={id} className="max-w-40 truncate font-normal text-muted-foreground" title={input.name}>
        {input.name}
      </Label>
      {control()}
    </div>
  )
}

/** The values "Try it" runs the action with, one row for each run. */
export function ActionExampleFields({ draft }: { draft: ActionDraft }) {
  const { inputs, agent } = draft.definition
  // Rows have no identity of their own, so removing one draws the rest again from their values.
  const [removed, setRemoved] = useState(0)
  if (!inputs.length) return null
  const setExamples = (update: (examples: Example[]) => Example[]) =>
    draft.change(current => ({ ...current, agent: { ...current.agent, examples: update(current.agent.examples) } }))
  return (
    <div className="space-y-2.5">
      {agent.examples.map((example, index) => (
        <div
          key={`${removed}:${index}`}
          role="group"
          aria-label={`Example ${index + 1}`}
          className="flex flex-wrap items-center gap-x-4 gap-y-2"
        >
          {inputs.map(input => (
            <ExampleField
              key={`${input.name}:${input.type}`}
              draft={draft}
              index={index}
              input={input}
              value={example.inputs[input.name] ?? ''}
            />
          ))}
          {agent.examples.length > 1 && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`Remove example ${index + 1}`}
              onClick={() => {
                setExamples(examples => examples.filter((_, position) => position !== index))
                setRemoved(count => count + 1)
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
      ))}
      {agent.examples.length < MAX_EXAMPLES && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setExamples(examples => [...examples, structuredClone(examples.at(-1)!)])}
        >
          <Plus aria-hidden="true" /> Add another example
        </Button>
      )}
    </div>
  )
}
