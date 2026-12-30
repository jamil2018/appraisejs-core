'use client'

import { exampleKind, searchTerm } from '@/lib/quality-journey/behavior-cases'
import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { useHydrated } from '@/hooks/use-hydrated'
import { changeApprovedCriteriaAction, saveJourneyDesignerAction } from '@/actions/coordinator/journey-designer-actions'
import {
  designerCommandSchema,
  needsCriteriaChange,
  type DesignerView,
  type DesignerCommand,
} from '@/lib/quality-journey/designer'
import { PagePermission, probeNames } from './designer-authorization'
import { EvidenceLinks, DesignEvidence } from './designer-evidence'
import { ApprovedCriteriaChange } from './criteria-check'
import { DesignerLivePreview } from './designer-live-preview'
import { DesignFindings, DesignerQuestion } from './designer-question'
import type { ActionResponse } from '@/types/form/actionHandler'

type DesignScope = { journeyId: string; projectId: string; expectedStateHash: string; version: number }

type Props = {
  view: DesignerView
  journeyId: string
  projectId: string
  stateHash: string
  editable: boolean
  preparing?: boolean
  watchPreparation?: boolean
}

function SearchExamples({
  request,
  disabled,
  save,
}: {
  request: NonNullable<DesignerView['searchRequest']>
  disabled: boolean
  save: (command: DesignerCommand) => void
}) {
  const { title, emptyQuery, emptyMessage } = request.known ?? {}
  const [terms, setTerms] = useState({ match: title ?? '', empty: emptyQuery ?? '' })
  if (request.discovery) {
    const { exhausted, needsMessage } = request.discovery
    return (
      <form
        className="space-y-3 text-sm"
        onSubmit={event => {
          event.preventDefault()
          const message = String(new FormData(event.currentTarget).get('message') ?? '').trim()
          save({ type: 'discoverExamples', ...(message && { emptyMessage: message }) })
        }}
      >
        {exhausted && (
          <p className="text-xs text-muted-foreground">
            Journey couldn’t find usable test data after three attempts. Check that the page loads and lists public
            items when signed out. Your approved criteria are saved.
          </p>
        )}
        {needsMessage && (
          <label className="block text-xs">
            What exact message should appear when “{request.label}” finds no matches on {request.page}?
            <input
              name="message"
              required
              autoComplete="off"
              maxLength={120}
              className="app-focus mt-1 block w-full rounded-md border bg-background p-2 text-sm"
            />
          </label>
        )}
        <Button type="submit" size="sm" disabled={disabled}>
          {exhausted ? 'Retry discovery' : 'Continue'}
        </Button>
      </form>
    )
  }
  const queries = request.variants?.map(key => searchTerm(key, terms[exampleKind(key)].trim())) ?? []
  const invalid = queries.some((q, i) => !q || q.length > 80 || queries.indexOf(q) !== i)
  return (
    <form
      className="space-y-3 rounded-xl border bg-muted/30 p-4 text-sm"
      onSubmit={e => {
        e.preventDefault()
        const values = new FormData(e.currentTarget)
        const example = (key: string) => ({
          query: String(values.get(key)),
          expected: String(values.get(key + 'Result')),
        })
        save({
          type: 'searchExamples',
          ...(request.match && { match: example('match') }),
          ...(request.empty && { empty: example('empty') }),
        })
      }}
    >
      <h3 className="font-medium">Public test data for “{request.label}”</h3>
      <p className="text-xs text-muted-foreground">
        Use public examples only. Appraise will submit these searches signed out on {request.page}, share the
        observations with the agent and repeat the checks during preparation.
      </p>
      {(['match', 'empty'] as const)
        .filter(k => request[k])
        .map(key => (
          <fieldset key={key} disabled={disabled} className="grid min-w-0 gap-2 sm:grid-cols-2">
            {[
              key === 'match' ? 'Search term with a match' : 'Search term with no matches',
              key === 'match' ? 'Exact title of a matching result' : 'Exact no-results message',
            ].map((label, i) => (
              <label key={label} className="text-xs text-muted-foreground">
                {label}
                <input
                  onChange={i ? undefined : e => setTerms({ ...terms, [key]: e.target.value })}
                  name={i ? key + 'Result' : key}
                  defaultValue={key === 'match' ? title : i ? emptyMessage : emptyQuery}
                  className="app-focus mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm text-foreground"
                  autoComplete="off"
                  required
                  maxLength={i ? 120 : 80}
                />
              </label>
            ))}
          </fieldset>
        ))}
      {queries.length > 0 && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {invalid
            ? 'Use distinct terms and a matching word long enough for the approved variants.'
            : 'Searches to check · ' + queries.join(' · ')}
        </p>
      )}
      <Button type="submit" size="sm" disabled={disabled || invalid}>
        Check these searches
      </Button>
    </form>
  )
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
  const [command, setCommand] = useState<DesignerCommand['type']>()
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const hydrated = useHydrated()
  const disabled = !editable || pending || !hydrated || uncertain || ['RUNNING', 'UNKNOWN'].includes(view.status)
  const working = pending || view.status === 'RUNNING' || (view.automatic && !view.permission)
  const stuck = needsCriteriaChange(view)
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
    setCommand(parsed.data.type)
    submit(scope => saveJourneyDesignerAction({ ...scope, command: parsed.data }))
  }
  function submit(send: (scope: DesignScope) => Promise<ActionResponse>) {
    if (disabled) return
    setError('')
    transition(async () => {
      try {
        const result = await send({ journeyId, projectId, expectedStateHash: stateHash, version: view.version })
        if (!result.success) setError(result.error ?? 'The design update could not be saved.')
        if (!result.success) refresh()
      } catch {
        setUncertain(true)
        setError('The response was interrupted. Reload this Journey to check the saved state before continuing.')
      }
    })
  }
  const issues = view.issues ?? []
  const hasDetails =
    view.probes.length + view.checkpoints.length + view.observations.length + view.checks.length > 0 ||
    view.questions.some(item => !item.open && item.choice)
  const canResume =
    view.status === 'PAUSED' && !issues.some(issue => issue.open) && !view.questions.some(item => item.open)
  return (
    <section aria-label="Journey designer" className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      {editable && (working || (watchPreparation && view.status === 'READY')) && (
        <DesignerLivePreview
          journeyId={journeyId}
          projectId={projectId}
          version={view.version}
          status={view.status}
          pendingCommand={pending ? command : undefined}
          onFinished={pending ? undefined : refresh}
        />
      )}
      {editable && view.permission && (
        <PagePermission
          key={view.permission.fingerprint}
          permission={view.permission}
          disabled={disabled}
          save={save}
        />
      )}
      {editable && !view.permission && view.status === 'AUTHORIZE' && view.searchRequest && (
        <SearchExamples key={view.version} request={view.searchRequest} save={save} disabled={disabled} />
      )}
      {editable && !view.permission && view.status === 'AUTHORIZE' && view.targetChoice && (
        <DesignerQuestion key={view.version} view={view} disabled={disabled} save={save} />
      )}
      {editable && !view.permission && view.discoveryRecovery && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {view.discoveryRecovery === 'REFRESH'
              ? 'Appraise updated before scenario design started. Refresh to recheck the same pages and continue with your approved criteria.'
              : 'The project setup changed. Check the selected environment and project resources before continuing. Your approved criteria are saved.'}
          </p>
          {view.discoveryRecovery === 'REFRESH' && (
            <Button type="button" size="sm" disabled={disabled} onClick={() => save({ type: 'refreshDiscovery' })}>
              Refresh and continue
            </Button>
          )}
        </div>
      )}
      {!view.permission && issues.length > 0 && (
        <DesignFindings view={view} disabled={disabled || Boolean(working)} save={save} />
      )}
      {editable && !view.permission && !working && view.retryInspection && (
        <div className="space-y-2">
          {view.interruptedPage && (
            <p role="alert" className="text-sm">
              The browser couldn’t open {view.interruptedPage} after three attempts. Check that the page loads in the
              selected environment, then retry this interrupted check. Other findings will stay open.
            </p>
          )}
          {!view.interruptedPage && issues.some(issue => issue.kind === 'technical' || issue.kind === 'access') && (
            <p className="text-xs text-muted-foreground">
              {issues.some(issue => issue.reason === 'SIGN_IN_REQUIRED')
                ? 'Design checks start signed out. Signing in for exploration only helps with Requirements. Check that the page is available to signed-out visitors before retrying.'
                : 'Check that the page loads in the selected environment and the control is available.'}
            </p>
          )}
          {!view.interruptedPage && (
            <p className="text-xs text-muted-foreground">
              Only unfinished checks will run again. Your approved criteria and verified checks are saved.
              {issues.some(issue =>
                view.probes.some(probe => probe.id === issue.probeId && ['activate', 'type'].includes(probe.kind)),
              ) && ' Retrying repeats the actions listed above.'}
            </p>
          )}
          <Button type="button" size="sm" disabled={disabled} onClick={() => save({ type: 'retryInspection' })}>
            {view.interruptedPage ? 'Retry page load' : preparing ? 'Retry preparation checks' : 'Retry design'}
          </Button>
        </div>
      )}
      {editable && view.status === 'UNKNOWN' && (
        <p role="alert" className="rounded-lg border border-warning-border bg-warning-surface p-3 text-warning">
          An action has an unknown outcome. Check the last checkpoint and reconcile the original action before
          continuing. Appraise will not repeat it.
        </p>
      )}
      {editable && !view.permission && canResume && (
        <Button type="button" disabled={disabled} onClick={() => save({ type: 'resume' })}>
          Resume design
        </Button>
      )}

      {editable && stuck && !view.canReviseCriteria && (
        <p role="status" className="text-xs text-muted-foreground">
          Appraise couldn’t find a way to check the approved criteria. The missing behavior remains unverified.
        </p>
      )}
      {editable && !working && view.canReviseCriteria && (
        <ApprovedCriteriaChange
          key={'criteria:' + view.version}
          check={view.criteriaCheck}
          stuck={stuck}
          disabled={disabled}
          onSend={feedback => submit(scope => changeApprovedCriteriaAction({ ...scope, feedback }))}
        />
      )}

      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {hasDetails && (
        <details className="space-y-3">
          <summary className="app-focus w-fit cursor-pointer rounded text-xs text-muted-foreground">
            Design details
          </summary>
          {view.probes.length > 0 && (
            <details id="design-scope" className="space-y-2">
              <summary className="app-focus w-fit cursor-pointer rounded">Design checks and coverage</summary>
              {view.probes.every(p => p.kind === 'inspect') && (
                <p className="text-xs text-muted-foreground">
                  These checks confirm which controls are visible and enabled. They don’t test what happens after you
                  use them.
                </p>
              )}
              <ol className="space-y-2">
                {view.probes.map(probe => {
                  const check = view.checks.findLast(item => item.probeId === probe.id)
                  return (
                    <li key={probe.id} className="space-y-1 border-l-2 pl-3">
                      <p className="font-medium">
                        {probeNames[probe.kind]} · {probe.route} · {probe.region === 'header' ? 'Header' : 'Page body'}
                      </p>
                      {probe.fieldName && <p>Control · {probe.fieldName}</p>}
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
                        <p className="my-2">
                          Dependent work will need a fresh check before this claim can be used again.
                        </p>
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
        </details>
      )}
    </section>
  )
}
