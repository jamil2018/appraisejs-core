'use client'

import dynamic from 'next/dynamic'
import { useState } from 'react'
import { ActionInvocationSummary } from '@/components/diagram/action-invocation-summary'
import type { DisplayedInvocation } from '@/lib/action-invocation-display'
import { scenarioStepIcon } from '../../quality-journeys/[journeyId]/scenario-flow-icons'

const FlowCanvas = dynamic(
  () => import('../../quality-journeys/[journeyId]/scenario-flow-canvas').then(module => module.ScenarioFlowCanvas),
  { ssr: false, loading: () => <p role="status">Loading saved scenario graph…</p> },
)

export type SavedScenarioStep = {
  id: string
  approvedStepId?: string
  label: string
  words: string
  action: DisplayedInvocation | null
}

export function SavedScenarioFlow({ steps, projectId }: { steps: SavedScenarioStep[]; projectId: string }) {
  const [selected, setSelected] = useState(0)
  if (!steps.length)
    return <p className="text-sm text-muted-foreground">No steps have been saved for this test scenario.</p>
  const step = steps[selected] ?? steps[0]!
  return (
    <section className="space-y-3" aria-label="Saved scenario flow">
      <p className="text-sm text-muted-foreground">
        Read-only view of the saved Action sequence. Viewing it does not edit, regenerate or run the test.
      </p>
      <FlowCanvas
        items={steps.map(row => ({
          title: row.words || row.label,
          subtitle: row.action?.id ?? 'Exact Action unavailable',
          kind: scenarioStepIcon(row.words),
        }))}
        label="Saved scenario graph"
        selectedIndex={selected}
        onSelect={setSelected}
      />
      <section className="space-y-2" aria-label="Selected saved step">
        <p className="text-sm font-medium">
          Step {selected + 1} · {step.label}
        </p>
        <p className="text-sm">{step.words}</p>
        {step.approvedStepId && (
          <p className="break-all text-xs text-muted-foreground">
            Approved step <code>{step.approvedStepId}</code>
          </p>
        )}
        <ActionInvocationSummary action={step.action} projectId={projectId} />
      </section>
    </section>
  )
}
