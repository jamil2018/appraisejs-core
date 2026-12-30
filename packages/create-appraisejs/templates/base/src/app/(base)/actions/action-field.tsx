import { Children, cloneElement, isValidElement, useId, type ReactElement } from 'react'

import { Label } from '@/components/ui/label'

/** A labelled control. Anything after the first child is shown under it. */
export function ActionField({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  const id = useId()
  const [control, ...supporting] = Children.toArray(children)
  const labelledControl = isValidElement(control)
    ? cloneElement(control as ReactElement<{ id?: string }>, { id })
    : control
  return (
    <div className={`space-y-2 ${wide ? 'sm:col-span-2' : ''}`}>
      <Label htmlFor={id}>{label}</Label>
      {labelledControl}
      {supporting}
    </div>
  )
}
