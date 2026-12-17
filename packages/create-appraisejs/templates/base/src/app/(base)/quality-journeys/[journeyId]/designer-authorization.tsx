'use client'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DesignerCommand, DesignerView } from '@/lib/quality-journey/designer'
export const probeNames = {
  activate: 'Control interaction',
  type: 'Text entry',
  inspect: 'Visible control',
  fill: 'Header search',
  detail: 'Known match',
  search: 'Search results',
  empty: 'No matches',
  blank: 'Blank input',
}

export function PagePermission({
  permission,
  save,
  disabled,
}: {
  permission: NonNullable<DesignerView['permission']>
  save: (command: DesignerCommand) => void
  disabled: boolean
}) {
  const [paused, setPaused] = useState(false)
  if (paused)
    return (
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        Page access paused.
        <Button variant="outline" size="sm" onClick={() => setPaused(false)}>
          Review access
        </Button>
      </div>
    )
  return (
    <section aria-label="Page access" className="space-y-2">
      <h3 className="font-medium">
        {permission.once
          ? 'Allow this request once?'
          : permission.action
            ? 'Allow this action in this Journey?'
            : 'Explore this page and share observations with the agent?'}
      </h3>
      <p className="break-all text-xs text-muted-foreground">{permission.page}</p>
      <p className="text-sm text-muted-foreground">
        {permission.once ? (
          <>
            {permission.action}. This control tried to send a request that may change stored data or affect other
            people.
            <strong className="block break-all">{permission.once}</strong>
            Appraise stopped before sending it. Allow once repeats the interaction and permits only this exact request,
            signed out. Future requests need separate approval.
          </>
        ) : permission.action ? (
          <>
            {permission.action}. This may change the app’s state. Journey can repeat this exact action during
            preparation and approved tests. It won’t send credentials or forward unverified writes.
          </>
        ) : (
          <>
            This page may contain sensitive information. Appraise will use the selected browser access to visit it and
            share its path, visible control labels and availability with the agent for this Journey. Appraise won’t sign
            in, type or submit anything.
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={() =>
            save({ type: permission.once ? 'allowEffect' : 'allowPage', fingerprint: permission.fingerprint })
          }
        >
          {permission.once ? 'Allow once' : permission.action ? 'Allow this action' : 'Allow exploration and sharing'}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setPaused(true)}>
          Not now
        </Button>
      </div>
    </section>
  )
}
