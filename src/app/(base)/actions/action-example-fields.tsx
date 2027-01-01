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
type TrialField = Pick<DraftDefinition['inputs'][number], 'name' | 'type'>
type FieldProps = { id: string; value: ExampleValue; onChange: (value: ExampleValue) => void }

const MAX_EXAMPLES = 20

function YesNoField({ id, onChange, value }: FieldProps) {
  const items = { true: 'Yes', false: 'No' }
  return (
    <Select
      items={items}
      value={value === undefined ? null : String(value)}
      onValueChange={next => onChange(next === 'true')}
    >
      <SelectTrigger id={id} className="w-24">
        <SelectValue placeholder="Choose" />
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
  const [text, setText] = useState(() => JSON.stringify(value, null, 2) ?? '')
  const [invalid, setInvalid] = useState(false)
  const forget = useEffectEvent(() => onValidity(id, true))
  useEffect(() => () => forget(), [])
  const update = (next: string) => {
    setText(next)
    if (!next.trim()) {
      setInvalid(false)
      onValidity(id, true)
      onChange(undefined)
      return
    }
    let parsed: ExampleValue
    try {
      parsed = JSON.parse(next) as ExampleValue
    } catch {
      onChange(undefined)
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
        placeholder="Enter JSON"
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
  field,
  value,
  expected = false,
}: {
  draft: ActionDraft
  index: number
  field: TrialField
  value: ExampleValue
  expected?: boolean
}) {
  const id = useId()
  const typed = draft.definition.outputs.length > 0
  const { name, type } = field
  const label = expected ? 'Expected ' + name : name
  const onChange = (next: ExampleValue) =>
    draft.change(current => {
      const examples = current.agent.examples.map((example, position) => {
        if (position !== index) return example
        const key = expected ? 'expected' : 'inputs'
        const values = { ...example[key] }
        if (next === undefined) delete values[name]
        else values[name] = next
        return { ...example, [key]: values }
      })
      return { ...current, agent: { ...current.agent, examples } }
    })
  const displayValue = typeof value === 'string' || typeof value === 'number' ? value : ''
  const control = () => {
    if (type === 'boolean') return <YesNoField id={id} value={value} onChange={onChange} />
    if (type === 'json')
      return <JsonField id={id} value={value} onChange={onChange} onValidity={draft.setExampleValidity} />
    const number = type === 'number'
    return (
      <Input
        id={id}
        className={typed ? 'min-w-0 font-mono text-[13px]' : number ? 'w-28' : 'w-44'}
        type={number ? 'number' : 'text'}
        step={number ? 'any' : undefined}
        placeholder={value === '' ? 'Empty string' : type}
        value={displayValue}
        onChange={event =>
          onChange(number ? (event.target.value === '' ? undefined : Number(event.target.value)) : event.target.value)
        }
      />
    )
  }
  return (
    <div className={typed ? 'min-w-0 space-y-1.5' : 'flex min-w-0 items-center gap-2'}>
      <Label
        htmlFor={id}
        className={
          typed
            ? 'flex items-center justify-between gap-2 text-xs'
            : 'max-w-40 truncate font-normal text-muted-foreground'
        }
        title={label}
      >
        <span className="truncate">{label}</span>
        {typed && (
          <span aria-hidden="true" className="font-mono text-xs font-normal text-muted-foreground">
            {type}
          </span>
        )}
      </Label>
      {control()}
    </div>
  )
}

/** The values "Try it" runs the action with, one row for each run. */
export function ActionExampleFields({ draft }: { draft: ActionDraft }) {
  const { inputs, agent, outputs } = draft.definition
  const typed = outputs.length > 0
  // Rows have no identity of their own, so removing one draws the rest again from their values.
  const [removed, setRemoved] = useState(0)
  if ((!inputs.length && !typed) || draft.problem) return null
  const setExamples = (update: (examples: Example[]) => Example[]) =>
    draft.change(current => ({ ...current, agent: { ...current.agent, examples: update(current.agent.examples) } }))
  return (
    <div className="space-y-2.5">
      {agent.examples.map((example, index) => {
        const title = (typed ? 'Test case ' : 'Example ') + (index + 1)
        const remove = agent.examples.length > 1 && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={'Remove ' + title.toLowerCase()}
            onClick={() => {
              setExamples(examples => examples.filter((_, position) => position !== index))
              setRemoved(count => count + 1)
            }}
          >
            <X aria-hidden="true" />
          </Button>
        )
        const fields = inputs.map(input => (
          <ExampleField
            key={input.name + ':' + input.type}
            draft={draft}
            index={index}
            field={input}
            value={example.inputs[input.name]}
          />
        ))
        return (
          <div
            key={removed + ':' + index}
            role="group"
            aria-label={title}
            className={
              typed
                ? 'min-w-0 space-y-3 rounded-xl border border-border bg-background/40 p-3'
                : 'flex flex-wrap items-center gap-x-4 gap-y-2'
            }
          >
            {typed ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">{title}</h3>
                  {remove}
                </div>
                {inputs.length ? (
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2">{fields}</div>
                ) : (
                  <p className="text-xs text-muted-foreground">No parameters</p>
                )}
                <div className="space-y-3 border-t border-border pt-3">
                  {outputs.map(output => (
                    <ExampleField
                      key={output.name + ':' + output.type}
                      draft={draft}
                      index={index}
                      field={output}
                      expected
                      value={
                        example.expected && Object.hasOwn(example.expected, output.name)
                          ? example.expected[output.name]
                          : undefined
                      }
                    />
                  ))}
                </div>
              </>
            ) : (
              <>
                {fields}
                {remove}
              </>
            )}
          </div>
        )
      })}
      {agent.examples.length < MAX_EXAMPLES && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() =>
            setExamples(examples => {
              const next = structuredClone(examples.at(-1)!)
              delete next.expected
              return [...examples, next]
            })
          }
        >
          <Plus aria-hidden="true" /> {typed ? 'Add test case' : 'Add another example'}
        </Button>
      )}
    </div>
  )
}
