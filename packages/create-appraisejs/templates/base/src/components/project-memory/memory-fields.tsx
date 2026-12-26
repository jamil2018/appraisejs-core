import { useId } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import type { Claim, View } from '@/services/project-memory/types'

type ChoiceProps = {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  disabled?: boolean
}

export function Choice({ label, value, options, onChange, disabled }: ChoiceProps) {
  const id = useId()
  return (
    <div className="min-w-0 space-y-1">
      <span id={id} className="text-xs font-medium">
        {label}
      </span>
      <Select value={value} items={options} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-labelledby={id}>
          <SelectValue placeholder={options.find(option => option.value === '')?.label} />
        </SelectTrigger>
        <SelectContent className="max-w-[min(34rem,90vw)]">
          {options.map(option => (
            <SelectItem
              className="[overflow-wrap:anywhere]"
              data-value={option.value}
              key={option.value}
              value={option.value}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

type Scope = Pick<Claim, 'environmentId' | 'route'>
type ScopeProps = Scope & { view: View; onChange: (scope: Scope) => void; disabled?: boolean }
export function ScopeFields({ view, environmentId, route, onChange, disabled }: ScopeProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Choice
        label="Environment"
        value={environmentId}
        disabled={disabled}
        options={[
          { value: '', label: 'Project-wide' },
          ...view.environments.map(env => ({ value: env.id, label: env.name })),
        ]}
        onChange={id => onChange({ environmentId: id, route })}
      />
      <label className="space-y-1 text-xs font-medium">
        Route
        <Input
          value={route}
          placeholder="Unspecified"
          maxLength={120}
          disabled={disabled}
          onChange={event => onChange({ environmentId, route: event.target.value })}
        />
      </label>
    </div>
  )
}
