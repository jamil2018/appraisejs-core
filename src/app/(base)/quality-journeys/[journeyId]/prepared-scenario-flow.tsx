'use client'

import { Network } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

import { ScenarioFlow, type ScenarioFlowStep, type ScenarioOperation } from './scenario-flow'

export type PreparedScenario = {
  capsuleId: string
  title: string
  steps: ScenarioFlowStep[]
  operations: ScenarioOperation[]
}

export function PreparedScenarioFlow({ scenarios }: { scenarios: PreparedScenario[] }) {
  const [selectedCapsuleId, setSelectedCapsuleId] = useState<string | null>(null)
  const scenario = scenarios.find(item => item.capsuleId === selectedCapsuleId) ?? scenarios[0]
  if (!scenario) return null

  return (
    <Card className="journey-chat-surface gap-4">
      <CardHeader className="pb-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <Network aria-hidden="true" className="size-4 text-primary" />
          Prepared actions
        </CardTitle>
        {scenarios.length === 1 && <CardDescription className="break-words">{scenario.title}</CardDescription>}
      </CardHeader>
      <CardContent className="min-w-0 space-y-5">
        {scenarios.length > 1 && (
          <div aria-label="Choose prepared scenario" className="flex flex-wrap gap-2" role="group">
            {scenarios.map(item => (
              <Button
                aria-pressed={scenario.capsuleId === item.capsuleId}
                className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left"
                key={item.capsuleId}
                onClick={() => setSelectedCapsuleId(item.capsuleId)}
                size="sm"
                variant={scenario.capsuleId === item.capsuleId ? 'default' : 'outline'}
              >
                <span className="min-w-0 break-words">{item.title}</span>
              </Button>
            ))}
          </div>
        )}
        <ScenarioFlow key={scenario.capsuleId} operations={scenario.operations} steps={scenario.steps} />
      </CardContent>
    </Card>
  )
}
