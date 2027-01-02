'use client'
import { useState, useTransition } from 'react'
import { saveWorkflow } from '@/actions/automation-repository/actions'

export function WorkflowPreference({
  projectId,
  revision,
  enabled,
}: {
  projectId: string
  revision: string
  enabled: boolean
}) {
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  return (
    <section className="app-surface space-y-2 rounded-xl p-4">
      <h2 className="font-semibold">Repository</h2>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={event => {
            const checked = event.currentTarget.checked
            setError('')
            start(async () => {
              try {
                const result = await saveWorkflow(projectId, revision, checked)
                if (!result.success) setError(result.error)
              } catch {
                setError('Could not save the workflow setting. Refresh and try again.')
              }
            })
          }}
        />
        Include GitHub Actions workflow
      </label>
      <p className="text-sm text-muted-foreground">
        Review the workflow in Changes before publishing. Turning this off leaves existing workflows in place.
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
