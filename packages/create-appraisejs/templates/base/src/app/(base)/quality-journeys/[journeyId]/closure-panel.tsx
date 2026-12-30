'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { withProjectScope } from '@/lib/project-scope'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import type { getQualityJourneyClosure } from '@/services/coordinator/quality-journey-closure-service'
import { openItemTexts } from './journey-result-summary'
import { closeQualityJourneyAction } from './closure-actions'

type Props = {
  compact?: boolean
  projectId: string
  journeyId: string
  stateHash: string
  closure: Awaited<ReturnType<typeof getQualityJourneyClosure>>
}

export function ClosurePanel({ projectId, journeyId, stateHash, closure, compact }: Props) {
  const [rationale, setRationale] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const key = useRef(crypto.randomUUID())
  const { replace } = useRouter()
  const risk = closure.unresolvedItems.length > 0
  function close() {
    setError(null)
    startTransition(async () => {
      const response = await closeQualityJourneyAction({
        journeyId,
        expectedStateHash: stateHash,
        reportRevisionId: closure.reportRevisionId,
        expectedReportHash: closure.reportHash,
        idempotencyKey: key.current,
        decision: risk ? 'RISK_ACCEPTED' : 'CLOSED',
        ...(risk ? { rationale, acceptedItemIds: closure.unresolvedItems.map(item => item.itemId) } : {}),
      })
      if (!response.success) {
        setError(response.error ?? 'Unable to close this journey.')
        return
      }
      replace(withProjectScope('/quality-journeys/' + encodeURIComponent(journeyId), projectId))
    })
  }
  if (!closure.reportRevisionId && !closure.receipt) return null
  if (compact && closure.receipt)
    return (
      <details className="space-y-3 border-t border-border/50 pt-3 text-sm [overflow-wrap:anywhere]">
        <summary className="app-focus w-fit cursor-pointer rounded-sm">
          {closure.receipt.decision === 'RISK_ACCEPTED' ? 'Closed with risks accepted' : 'Journey closed'}
        </summary>
        <ClosureReceipt closure={closure} />
        <UnresolvedItems items={closure.unresolvedItems} />
        <ReportReference closure={closure} />
      </details>
    )
  return (
    <Card role="region" aria-label="Terminal journey review">
      <CardHeader>
        <CardTitle>{closure.receipt ? 'Journey closed' : 'Close journey'}</CardTitle>
        <CardDescription>
          {closure.receipt
            ? 'Your results and evidence are saved in History.'
            : 'Closing saves this report as the final result.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {closure.receipt ? <ClosureReceipt closure={closure} /> : null}
        <UnresolvedItems items={closure.unresolvedItems} />
        {!closure.receipt ? (
          <ClosureDecisionForm
            blockers={closure.blockers}
            risk={risk}
            rationale={rationale}
            accepted={accepted}
            pending={pending}
            onRationale={setRationale}
            onAccepted={setAccepted}
            onClose={close}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <details>
          <summary className="cursor-pointer text-xs">Report details</summary>
          <ReportReference closure={closure} />
        </details>
      </CardContent>
    </Card>
  )
}

function ReportReference({ closure }: Pick<Props, 'closure'>) {
  return (
    <p className="break-all">
      Report: {closure.reportRevisionId} · {closure.reportHash}
    </p>
  )
}
function ClosureReceipt({ closure }: Pick<Props, 'closure'>) {
  const receipt = closure.receipt!
  return (
    <>
      <p>
        {receipt.decision === 'RISK_ACCEPTED'
          ? 'Closed with explicit risk acceptance'
          : 'Closed without unresolved items'}
      </p>
      <details>
        <summary className="cursor-pointer text-xs">Closure details</summary>
        <p>
          Recorded by {receipt.actorId} on {receipt.closedAt}.
        </p>
        <p className="break-all">
          Receipt: {receipt.closureId} · {closure.contentHash}
        </p>
      </details>
      {receipt.riskAcceptance ? <p>Rationale: {receipt.riskAcceptance.rationale}</p> : null}
    </>
  )
}
function UnresolvedItems({ items }: { items: Props['closure']['unresolvedItems'] }) {
  return items.length ? (
    <section aria-label="Known failures and limitations">
      <h3 className="font-medium">Known failures and limitations</h3>
      <ul className="mt-2 list-disc space-y-2 pl-5">
        {openItemTexts(items).map(text => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </section>
  ) : null
}
function ClosureDecisionForm({
  blockers,
  risk,
  rationale,
  accepted,
  pending,
  onRationale,
  onAccepted,
  onClose,
}: {
  blockers: string[]
  risk: boolean
  rationale: string
  accepted: boolean
  pending: boolean
  onRationale(value: string): void
  onAccepted(value: boolean): void
  onClose(): void
}) {
  const disabled = pending || blockers.length > 0 || (risk && (!accepted || !rationale.trim()))
  return (
    <>
      <Blockers messages={blockers} />
      {risk ? (
        <>
          <label className="block font-medium" htmlFor="closure-rationale">
            Risk acceptance rationale
          </label>
          <Textarea id="closure-rationale" value={rationale} onChange={event => onRationale(event.target.value)} />
          <label className="flex items-start gap-2">
            <Checkbox className="mt-0.5" checked={accepted} onCheckedChange={checked => onAccepted(checked === true)} />
            I accept every listed failure and limitation for this exact report.
          </label>
        </>
      ) : null}
      <Button className="h-auto min-h-9 max-w-full whitespace-normal" onClick={onClose} disabled={disabled}>
        {risk ? 'Accept risks and close journey' : 'Approve report and close journey'}
      </Button>
    </>
  )
}
function Blockers({ messages }: { messages: string[] }) {
  return messages.length ? (
    <ul className="space-y-1 text-warning">
      {messages.map(message => (
        <li key={message}>{message}</li>
      ))}
    </ul>
  ) : null
}
