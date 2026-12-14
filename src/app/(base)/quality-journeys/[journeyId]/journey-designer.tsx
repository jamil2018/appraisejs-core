'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { useHydrated } from '@/hooks/use-hydrated'
import { saveJourneyDesignerAction } from '@/actions/coordinator/journey-designer-actions'
import { designerCommandSchema, type DesignerView, type DesignerCommand } from '@/lib/quality-journey/designer'
import { DesignerAuthorization, probeNames } from './designer-authorization'
import { EvidenceLinks, DesignEvidence } from './designer-evidence'
import { DesignerLivePreview } from './designer-live-preview'
import { DesignerQuestion } from './designer-question'

type Props = {
  view: DesignerView
  journeyId: string
  projectId: string
  stateHash: string
  editable: boolean
  preparing?: boolean
  watchPreparation?: boolean
}

export function JourneyDesigner({
  view,
  journeyId,
  projectId,
  stateHash,
  editable,
  preparing = false,
  watchPreparation = false,
}: Props) {
  const { refresh } = useRouter()
  const [pending, transition] = useTransition()
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const hydrated = useHydrated()
  const disabled = !editable || pending || !hydrated || uncertain || ['RUNNING', 'UNKNOWN'].includes(view.status)
  const working = pending || view.status === 'RUNNING'
  function save(input: DesignerCommand) {
    if (disabled) return
    const parsed = designerCommandSchema.safeParse(input)
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join(' · ')
      setError(
        'Check ' + (field || 'the form') + '. Use short public examples and local paths without query parameters.',
      )
      return
    }
    setError('')
    transition(async () => {
      try {
        const result = await saveJourneyDesignerAction({
          journeyId,
          projectId,
          expectedStateHash: stateHash,
          version: view.version,
          command: parsed.data,
        })
        if (!result.success) setError(result.error ?? 'The design update could not be saved.')
        if (!result.success) refresh()
      } catch {
        setUncertain(true)
        setError('The response was interrupted. Reload this Journey to check the saved state before continuing.')
      }
    })
  }
  const canResume = view.status === 'PAUSED' && !view.questions.some(item => item.open)
  return (
    <section aria-label="Journey designer" className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      {view.probes.length > 0 && (
        <details id="design-scope" className="space-y-2">
          <summary className="app-focus w-fit cursor-pointer rounded">Approved examples and coverage</summary>
          <ol className="space-y-2">
            {view.probes.map(probe => {
              const check = view.checks.findLast(item => item.probeId === probe.id)
              return (
                <li key={probe.id} className="space-y-1 border-l-2 pl-3">
                  <p className="font-medium">
                    {probeNames[probe.kind]} · {probe.route} · {probe.region === 'header' ? 'Header' : 'Page body'}
                  </p>
                  {probe.query && <p>Example · {probe.query}</p>}
                  {probe.expected && <p>Expected · {probe.expected}</p>}
                  {probe.detailRoute && <p>Detail path · {probe.detailRoute}</p>}
                  {view.requirements
                    .filter(item => probe.requirementIds.includes(item.id))
                    .map(item => (
                      <p key={item.id} className="text-xs text-muted-foreground">
                        {item.label}
                      </p>
                    ))}
                  {check && <EvidenceLinks observations={view.observations} ids={check.observationIds} />}
                </li>
              )
            })}
          </ol>
        </details>
      )}
      {editable && (working || (watchPreparation && view.status === 'READY')) && (
        <DesignerLivePreview
          journeyId={journeyId}
          projectId={projectId}
          version={view.version}
          status={view.status}
          onFinished={pending ? undefined : refresh}
        />
      )}
      <DesignEvidence
        view={view}
        action={
          editable && !preparing
            ? check =>
                check.status === 'VERIFIED' && (
                  <details>
                    <summary className="app-focus w-fit cursor-pointer rounded text-xs text-selection">
                      Invalidate this claim
                    </summary>
                    <p className="my-2">Dependent work will need a fresh check before this claim can be used again.</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={disabled}
                      onClick={() => save({ type: 'invalidate', claimRevisionId: check.claimRevisionId })}
                    >
                      Confirm invalidation
                    </Button>
                  </details>
                )
            : undefined
        }
      />
      {editable && !preparing && view.status === 'AUTHORIZE' && (
        <DesignerAuthorization view={view} save={save} disabled={disabled} />
      )}
      {view.questions.map(question => (
        <DesignerQuestion
          key={JSON.stringify([question.id, question.choice, question.open, question.observationIds])}
          preparing={preparing}
          question={question}
          view={view}
          disabled={disabled}
          save={save}
        />
      ))}
      {editable && view.status === 'UNKNOWN' && (
        <p role="alert" className="rounded-lg border border-warning-border bg-warning-surface p-3 text-warning">
          An action has an unknown outcome. Check the last checkpoint and reconcile the original action before
          continuing. Appraise will not repeat it.
        </p>
      )}
      {editable && canResume && (
        <Button type="button" disabled={disabled} onClick={() => save({ type: 'resume' })}>
          Resume design
        </Button>
      )}
      {pending && <p role="status">Waiting for the designer to save this checkpoint…</p>}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  )
}
