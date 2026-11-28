'use client'

import { ArrowRight, Network } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export type PreparedScenario = {
  scenarioRevisionId: string
  title: string
  steps: Array<{
    stepId: string
    title: string
    expected?: string
    operations: Array<{ operationId: string; inputs: Record<string, string> }>
  }>
}

export function PreparedScenarioFlow({ scenarios }: { scenarios: PreparedScenario[] }) {
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null)
  const [selectedStep, setSelectedStep] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const scenario = scenarios.find(item => item.scenarioRevisionId === selectedScenarioId) ?? scenarios[0]
  if (!scenario) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Network aria-hidden="true" className="size-4 text-primary" />
          Prepared actions
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div aria-label="Choose prepared scenario" className="flex gap-2 overflow-x-auto pb-1">
          {scenarios.map(item => (
            <Button
              aria-pressed={scenario.scenarioRevisionId === item.scenarioRevisionId}
              className="shrink-0"
              key={item.scenarioRevisionId}
              onClick={() => {
                setSelectedScenarioId(item.scenarioRevisionId)
                setSelectedStep(0)
                setExpanded(false)
              }}
              size="sm"
              variant={scenario.scenarioRevisionId === item.scenarioRevisionId ? 'default' : 'outline'}
            >
              {item.title}
            </Button>
          ))}
        </div>
        <div aria-label="Prepared action flow" className="overflow-x-auto rounded-lg bg-background p-3" role="group">
          <div className="flex min-w-max items-center gap-2">
            {scenario.steps.map((step, index) => (
              <div className="flex items-center gap-2" key={step.stepId}>
                {index > 0 && <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
                <button
                  aria-pressed={selectedStep === index}
                  className="app-focus max-w-44 rounded-lg border border-border/60 bg-muted px-3 py-2 text-left text-xs aria-pressed:border-primary aria-pressed:bg-selection-surface aria-pressed:text-selection"
                  onClick={() => setSelectedStep(index)}
                  type="button"
                >
                  {index + 1}. {step.title}
                </button>
              </div>
            ))}
          </div>
        </div>
        {scenario.steps.length > 1 && (
          <Button onClick={() => setExpanded(!expanded)} size="sm" variant="outline">
            {expanded ? 'Collapse flow' : 'Expand flow'}
          </Button>
        )}
        <div className="space-y-4">
          {(expanded ? scenario.steps : scenario.steps.slice(selectedStep, selectedStep + 1)).map((step, index) => (
            <section className="rounded-lg border border-border/50 bg-background p-4" key={step.stepId}>
              <h3 className="text-sm font-semibold">
                Step {expanded ? index + 1 : selectedStep + 1} · {step.title}
              </h3>
              {step.expected && (
                <p className="mt-2 text-sm text-muted-foreground">Expected outcome · {step.expected}</p>
              )}
              <ol className="mt-3 space-y-3">
                {step.operations.map((operation, operationIndex) => (
                  <li className="rounded-lg bg-card p-3 text-xs" key={`${operation.operationId}:${operationIndex}`}>
                    <p className="font-mono text-foreground">{operation.operationId}</p>
                    {Object.keys(operation.inputs).length > 0 && (
                      <dl className="mt-2 grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
                        {Object.entries(operation.inputs).map(([name, value]) => (
                          <div className="contents" key={name}>
                            <dt className="break-all text-muted-foreground">{name}</dt>
                            <dd className="break-all font-mono">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}
