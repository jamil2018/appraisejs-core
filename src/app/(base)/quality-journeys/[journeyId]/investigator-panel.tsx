'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { investigationAction } from '../quality-journey-investigation-actions'

type Investigation = Awaited<ReturnType<typeof investigationAction>>

function ObservationDetail({ detail }: { detail: string }) {
  if (!detail.startsWith('{')) return <p className="mt-1 break-words text-xs text-muted-foreground">{detail}</p>
  let labels: string[]
  try {
    const data = JSON.parse(detail)
    labels = [
      ...(data.headings ?? []),
      ...(data.examples ?? []).map((e: { title?: string }) => e.title),
      ...(data.controls ?? []).map((c: { name?: string }) => c.name),
    ].filter((v): v is string => typeof v === 'string' && v.length > 0)
  } catch {
    return <p className="text-xs text-muted-foreground">Partial page observation</p>
  }
  return (
    <details className="mt-1 text-xs text-muted-foreground">
      <summary>Page observations</summary>
      <ul className="mt-1 list-disc pl-4">
        {[...new Set(labels)].map(label => (
          <li key={label} className="break-words">
            {label}
          </li>
        ))}
      </ul>
    </details>
  )
}
const stopLabels = {
  characterized: 'Behavior characterized',
  scope: 'Permission limit',
  exhausted: 'Useful comparisons exhausted',
  budget: 'Investigation budget reached',
  stalled: 'No new evidence',
}
const verdictLabels: Record<string, string> = {
  TARGET_DEFECT: 'Application defect supported',
  VALIDATION_DEFECT: 'Test issue supported',
  ENVIRONMENT: 'Environment issue supported',
  DATA_ISSUE: 'Data issue supported',
  INTERMITTENT: 'Intermittent behavior supported',
  INCONCLUSIVE: 'Still inconclusive',
}

type Props = {
  initialScenarioId?: string
  journeyId: string
  reportId: string
  active: boolean
}

export function InvestigatorPanel({ journeyId, reportId, active, initialScenarioId }: Props) {
  const [result, setResult] = useState<Investigation | null>(null)
  const [selectedScenarioId, setSelectedScenarioId] = useState(initialScenarioId)
  const [requesting, setRequesting] = useState(false)
  const [error, setError] = useState('')
  const autoStarted = useRef(false)
  const inFlight = useRef(false)
  const resultRef = useRef<Investigation | null>(null)

  const request = useCallback(
    async (mode: 'read' | 'start' | 'retry') => {
      if (inFlight.current) return
      inFlight.current = true
      if (mode !== 'read') setRequesting(true)
      try {
        const scenarioId = selectedScenarioId ?? (mode === 'read' ? undefined : resultRef.current?.scenarioId)
        const response = await investigationAction({
          journeyId,
          reportId,
          mode,
          ...(scenarioId && { scenarioId }),
        })
        resultRef.current = response
        setResult(response)
        setError('')
      } catch {
        setError('Investigation status is unavailable. Reload this Journey to check its saved state.')
      } finally {
        inFlight.current = false
        setRequesting(false)
      }
    },
    [journeyId, reportId, selectedScenarioId],
  )

  useEffect(() => {
    autoStarted.current = false
    resultRef.current = null
    setResult(null)
    void request('read')
  }, [request])

  useEffect(() => {
    if (!active || !result?.auto || result.status !== 'ready' || autoStarted.current) return
    autoStarted.current = true
    void request('start')
  }, [active, request, result])

  useEffect(() => {
    if (result?.status !== 'running') return
    const timer = setInterval(() => void request('read'), 2500)
    return () => clearInterval(timer)
  }, [request, result])

  useEffect(() => {
    if (result?.status !== 'complete') return
    const anchor = window.location.hash.slice(1)
    if (/^investigation(?:-check-\d+)?$/.test(anchor)) {
      document.getElementById(anchor)?.scrollIntoView?.({ block: 'center' })
    }
  }, [result?.status])

  if (result?.status === 'unavailable' && !result.scenarios?.length) return null

  return (
    <section
      id="investigation"
      aria-label="Failure investigation"
      className="space-y-3 rounded-xl border border-border bg-card/40 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Failure investigation</h2>
          <p className="text-sm text-muted-foreground">
            Investigates the inconclusive check and reassesses its result.
          </p>
        </div>
        {active && result?.status === 'ready' && !result.auto && (
          <Button disabled={requesting} onClick={() => void request('start')}>
            Investigate failure
          </Button>
        )}
        {active && result?.status === 'complete' && result.canInvestigate && (
          <Button disabled={requesting} onClick={() => void request('start')}>
            Investigate again
          </Button>
        )}
        {active && result?.retryable && !result.canInvestigate && (
          <Button disabled={requesting} onClick={() => void request('retry')}>
            Retry investigation
          </Button>
        )}
      </div>
      {!!result?.scenarios?.length && result.scenarios.length > 1 && (
        <label className="block max-w-sm space-y-1 text-sm">
          <span className="text-muted-foreground">Inconclusive scenario</span>
          <select
            className="app-focus w-full rounded-md border border-border bg-background px-3 py-2"
            value={selectedScenarioId ?? result.scenarioId ?? result.scenarios[0].id}
            disabled={requesting || result.status === 'running'}
            onChange={event => setSelectedScenarioId(event.target.value)}
          >
            {result.scenarios.map(scenario => (
              <option key={scenario.id} value={scenario.id}>
                {scenario.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {(!result || result.status === 'running' || requesting) && (
        <p role="status" className="text-sm text-muted-foreground">
          {result?.status === 'running'
            ? 'Investigating the check and reassessing the failure…'
            : 'Checking investigation status…'}
        </p>
      )}
      {result?.message && <p className="text-sm text-muted-foreground">{result.message}</p>}
      {!active && result?.status === 'ready' && (
        <p className="text-sm text-muted-foreground">This Journey closed before an investigation began.</p>
      )}
      {result?.status === 'unavailable' && (
        <p className="text-sm text-muted-foreground">No investigation is available for this scenario.</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {result?.status === 'complete' && (
        <div className="space-y-3 text-sm">
          {result.prior?.map(earlier => (
            <details key={earlier.attemptId} className="text-muted-foreground">
              <summary>Earlier assessment · {verdictLabels[earlier.result.verdict]}</summary>
              <p>{earlier.result.triager}</p>
            </details>
          ))}
          <p className="font-medium">{verdictLabels[result.verdict ?? ''] ?? 'Investigation complete'}</p>
          {result.stopReason && (
            <p className="text-xs text-muted-foreground">
              {result.observations?.length ?? 0} checks · {result.rounds} rounds · {stopLabels[result.stopReason]}
            </p>
          )}
          {!!result.behaviors?.length && (
            <ul aria-label="Observed behaviors" className="divide-y rounded-md border px-3">
              {result.behaviors.map(finding => (
                <li key={finding.statement} className="space-y-1 py-2">
                  <p>{finding.statement}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {finding.confidence === 'HIGH' ? 'High confidence' : 'Medium confidence'} · Checks
                    {finding.citations.map(n => (
                      <a
                        key={n}
                        className="app-focus underline"
                        href={'#investigation-check-' + n}
                        aria-label={'View check ' + n}
                      >
                        {n}
                      </a>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!!result.observations?.length && (
            <ol className="space-y-2" aria-label="Investigation checks">
              {result.observations.map(({ probe, outcome, detail }, index) => (
                <li
                  key={index}
                  id={'investigation-check-' + (index + 1)}
                  className="scroll-mt-6 rounded-md border px-3 py-2 target:border-primary"
                >
                  <span className="font-medium">
                    {index + 1}. {result.experiments?.[index]?.purpose ?? probe}
                  </span>
                  <span className="ml-2 text-muted-foreground">{outcome}</span>
                  {result.experiments?.[index] && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {result.experiments[index].tool} · {result.experiments[index].route}
                      {result.experiments[index].value && outcome !== 'blocked' && (
                        <>
                          {' '}
                          · <code className="whitespace-pre-wrap break-all">“{result.experiments[index].value}”</code>
                        </>
                      )}
                    </span>
                  )}
                  {detail && <ObservationDetail detail={detail} />}
                </li>
              ))}
            </ol>
          )}
          {result.investigator && (
            <p>
              <span className="text-muted-foreground">Investigator </span>
              {result.investigator}
            </p>
          )}
          {result.triager && (
            <p>
              <span className="text-muted-foreground">Reassessment </span>
              {result.triager}
            </p>
          )}
          {!!result.citations?.length && (
            <p className="text-xs text-muted-foreground">
              {result.citations.includes(0)
                ? 'Based on the sealed run' +
                  (result.citations.length > 1 ? ' and checks ' + result.citations.filter(n => n !== 0).join(', ') : '')
                : 'Based on checks ' + result.citations.join(', ')}
            </p>
          )}
          {result.learning && !result.behaviors?.length && (
            <p>
              <span className="text-muted-foreground">Understanding </span>
              {result.learning}
            </p>
          )}
          {result.model && (
            <p className="text-xs text-muted-foreground">
              Reviewed with {result.model}
              {result.memoryCount !== undefined && ' · ' + result.memoryCount + ' prior understandings'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
