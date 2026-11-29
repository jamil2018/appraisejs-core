'use client'

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type Environment = { id: string; name: string }

export function JourneyEnvironmentSelect({
  controlId,
  environments,
  value,
  onValueChange,
  disabled,
  triggerClassName,
}: {
  controlId: string
  environments: Environment[]
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  triggerClassName?: string
}) {
  return (
    <Select
      items={environments.map(environment => ({ value: environment.id, label: environment.name }))}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
    >
      <SelectTrigger id={controlId} className={triggerClassName}>
        <SelectValue placeholder="Choose environment" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {environments.map(environment => (
            <SelectItem key={environment.id} value={environment.id}>
              {environment.name}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
