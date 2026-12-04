'use client'

import { useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  journeyStageInputSchema,
  journeyStageFindingSchema,
  type JourneyStageDefinition,
  type JourneyStageFinding,
} from '@/lib/quality-journey/stage-definition'
import { StageFinding } from './stage-finding'

/** Optional manual provider handoff uses only the declared input. The local finding is displayed separately from Appraise evidence. */
export function StageAgentReview({
  definition,
  input,
}: {
  definition: JourneyStageDefinition
  input: z.infer<typeof journeyStageInputSchema>
}) {
  const [response, setResponse] = useState('')
  const [notice, setNotice] = useState('')
  const [finding, setFinding] = useState<JourneyStageFinding | null>(null)
  if (!definition.behavior.agentPrompt) return null
  const brief = JSON.stringify(
    {
      instructions: definition.behavior.agentPrompt,
      input,
      output: {
        status: 'READY | ATTENTION | UNAVAILABLE',
        summary: 'Short finding',
        items: ['Supporting observation'],
      },
    },
    null,
    2,
  )
  return (
    <details className="space-y-2 text-sm">
      <summary className="app-focus cursor-pointer">Review with an agent</summary>
      <label className="block space-y-1">
        Agent brief
        <Textarea readOnly value={brief} />
      </label>
      <Button
        size="sm"
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(brief)
            setNotice('Copied agent brief.')
          } catch {
            setNotice('Select and copy the brief above.')
          }
        }}
      >
        Copy agent brief
      </Button>
      <label className="block space-y-1">
        Agent finding (JSON)
        <Textarea
          maxLength={12000}
          value={response}
          onChange={e => {
            setResponse(e.target.value)
            setFinding(null)
            setNotice('')
          }}
        />
      </label>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          try {
            const parsed = journeyStageFindingSchema.parse(JSON.parse(response))
            setFinding(parsed)
            setNotice('Advisory finding shown for this view.')
          } catch {
            setFinding(null)
            setNotice('Enter a JSON finding with status, summary and items matching the brief.')
          }
        }}
      >
        Review finding
      </Button>
      {notice && <p role="status">{notice}</p>}
      {finding && <StageFinding definition={{ ...definition, title: 'Agent finding' }} finding={finding} />}
    </details>
  )
}
