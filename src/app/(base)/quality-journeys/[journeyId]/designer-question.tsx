'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DesignerCommand, DesignerView, DesignProbe } from '@/lib/quality-journey/designer'
import { AnalysisAnswerOptions } from './analysis-answer-options'
import { EvidenceLinks } from './designer-evidence'

type Issue = NonNullable<DesignerView['issues']>[number]
type Props = { view: DesignerView; disabled: boolean; save: (command: DesignerCommand) => void }

export function DesignerQuestion({ view, disabled, save }: Props) {
  const [answer, setAnswer] = useState('')
  const choice = view.targetChoice
  if (!choice) return null
  const prompt = 'Which “' + choice.name + '” control should Journey use on ' + choice.route + '?'
  const selected = choice.options.find(o => o.label === answer)
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <h3 className="font-medium">{prompt}</h3>
      <p className="text-muted-foreground">
        Your instruction was “{choice.action}” Two controls match. Choose which one to test.
      </p>
      <p>Expected result · {choice.expected}</p>
      <AnalysisAnswerOptions
        fixedChoices
        recommendFirst={false}
        suggestions={choice.options.map(o => o.label)}
        prompt={prompt}
        pending={disabled}
        answer={answer}
        onChange={setAnswer}
      />
      <Button
        size="sm"
        type="button"
        disabled={disabled || !selected}
        onClick={() => selected && save({ type: 'chooseTarget', fingerprint: selected.fingerprint })}
      >
        Use selected control
      </Button>
    </section>
  )
}

const messages: Record<string, string> = {
  REQUEST_FAILED: 'The app could not load the data needed for this check.',
  FIELD_MOVED: 'The field appeared in a different part of the page.',
  REGION_MISMATCH: 'The control appeared outside the expected part of the page.',
  EMPTY_MESSAGE_CHANGED: 'The page showed a different message for an empty result.',
  UNRELATED_MATCHES: 'The page also returned items that did not match.',
  STALE_FIELD: 'The page replaced the input before Journey could enter the example.',
  STALE_TARGET: 'The control changed before Journey could use it.',
  STALE_SUBMISSION: 'The form changed before submission.',
  STALE_LINK: 'The link changed before Journey could open it.',
  INCOMPLETE_STATE: 'Appraise captured only part of the page.',
  RESOURCE_UNAVAILABLE: 'A required page resource failed to load.',
  BROWSER_UNAVAILABLE: 'Journey could not start the browser. Check that the local browser is installed and available.',
  DOCUMENT_UNAVAILABLE: 'The starting page did not load.',
  CAPTURE_UNAVAILABLE: 'The browser could not capture a stable page.',
  PARTIAL_RENDER: 'The page did not finish rendering.',
  SIGNAL_NOT_FOUND: 'The expected result was missing from the page after the action.',
  TRANSITION_UNCONFIRMED: 'Journey could not confirm that the page changed after the action.',
  FIELD_NOT_FOUND: 'The expected input was missing.',
  FIELD_NOT_ACTIONABLE: 'Journey could not use the input.',
  FIELD_VALUE_UNCONFIRMED: 'The field did not show the expected value.',
  FIELD_NO_LONGER_USABLE: 'The field was no longer usable after the action.',
  SUBMIT_NOT_ACTIONABLE: 'Journey could not use the submit button.',
  TARGET_NOT_FOUND: 'The expected control was missing.',
  TARGET_NOT_ACTIONABLE: 'The control was unavailable or could not be identified reliably.',
  SIGNAL_NOT_ACTIONABLE: 'The result appeared, but Journey could not verify it reliably.',
  AMBIGUOUS_TARGET: 'More than one control matched the approved step.',
  AMBIGUOUS_FIELD: 'Several fields matched the same step.',
  AMBIGUOUS_SIGNAL: 'More than one result matched the expected text.',
  AMBIGUOUS_RESULT_REGION: 'Journey could not distinguish results from other page content.',
  STORED_CLAIM_DIFFERS: 'The observation conflicts with an earlier check.',
  BINDING_CHANGED:
    'The same outcome appeared, but the way to locate the control changed. Recheck it before reviewing a revised scenario.',
  DETAIL_UNCONFIRMED: 'Journey could not confirm the selected item opened.',
  HIDDEN_RESULT_ITEMS: 'Hidden results prevented an accurate count.',
  UNSUPPORTED_FORM: 'The form could send extra data. Journey stopped before entering the example.',
  PROTECTED_DESTINATION: 'The control leads to a protected page. Journey stopped before opening it.',
  OPAQUE_REQUEST_BLOCKED:
    'The app tried to send data in the background. Journey could not independently verify the result.',
  UNAPPROVED_REQUEST: 'The browser blocked a request outside the selected app or permitted actions.',
  UNAPPROVED_SUBMISSION: 'The browser stopped before entering the example.',
  SIGN_IN_REQUIRED: 'The page requires sign-in.',
  PUBLIC_EXAMPLE_REQUIRED: 'The example could contain private data.',
}
const headings = {
  regression: 'Potential regression',
  technical: 'Browser check interrupted',
  access: 'Verification blocked',
  review: 'Control changed',
}
function action(p: DesignProbe) {
  const label = p.fieldName ?? (p.kind === 'inspect' ? p.expected : '') ?? ''
  const target = label ? '“' + label + '”' : 'the field'
  switch (p.kind) {
    case 'activate':
      return 'Click ' + target
    case 'inspect':
      return 'Check ' + target
    case 'type':
    case 'fill':
      return 'Enter text in ' + target
    case 'blank':
      return 'Submit ' + target + ' without a value'
    case 'detail':
      return 'Open a result from ' + target
    default:
      return 'Search using ' + target
  }
}
function observation(issue: Issue) {
  const observed = issue.current?.split(' · ').slice(1).join(' · ')
  if (observed && observed !== 'No reliable observation' && issue.reason !== 'BINDING_CHANGED') return observed
  return messages[issue.reason] ?? 'Journey could not verify this step. The check remains open.'
}
export function DesignFindings({ view, disabled, save }: Props) {
  const groups = new Map<string, { issue: Issue; probe: DesignProbe }[]>()
  for (const issue of view.issues ?? []) {
    const probe = view.probes.find(p => p.id === issue.probeId)
    if (!probe) continue
    const key = JSON.stringify([
      issue.kind,
      issue.reason,
      probe.kind,
      probe.route,
      probe.region,
      probe.fieldName,
      probe.expected,
      observation(issue),
      issue.kind === 'review' ? issue.id : null,
    ])
    const group = groups.get(key) ?? []
    group.push({ issue, probe })
    groups.set(key, group)
  }
  if (!groups.size) return null
  return (
    <div className="space-y-3">
      {Array.from(groups.values()).map(group => {
        const { probe, issue } = group[0]
        const expected = probe.expected
        const region = probe.region === 'header' ? 'Header' : probe.region === 'main' ? 'Page body' : 'Page'
        return (
          <section
            key={issue.id}
            aria-label={headings[issue.kind] + ' · ' + action(probe)}
            className="space-y-2 rounded-xl border bg-card p-4 text-sm"
          >
            <h3 className="font-medium">
              <span className="text-warning">{headings[issue.kind]}</span> · {action(probe)}
            </h3>
            <p className="break-all text-xs text-muted-foreground">
              {region} · {probe.route}
            </p>
            {group.map(({ probe: p, issue: item }) => (
              <div key={item.id} className="space-y-1">
                {item.behavior && <p>{item.behavior}</p>}
                {p.query && (
                  <p className="break-words">
                    <span className="text-muted-foreground">Input · </span>“{p.query}”
                  </p>
                )}
              </div>
            ))}
            {expected && (
              <p>
                <span className="text-muted-foreground">Expected · </span>
                {probe.kind === 'inspect' ? 'Visible and enabled · ' : ''}“{expected}”
              </p>
            )}
            {issue.outcome && !expected && <p className="text-xs text-muted-foreground">{issue.outcome}</p>}
            <p>
              <span className="text-muted-foreground">Observed · </span>
              {observation(issue)}
            </p>
            {!issue.open && (
              <p className="text-xs text-muted-foreground">
                Journey recorded the action. The test will check the original expected result.
              </p>
            )}
            {issue.attempts === 3 && (
              <p className="text-xs text-muted-foreground">Still unverified after three attempts.</p>
            )}
            {issue.note && <p>Previous note · {issue.note}</p>}
            <details>
              <summary className="app-focus w-fit cursor-pointer text-xs text-muted-foreground">
                Check details ({group.length})
              </summary>
              {group.map(({ issue: item, probe: p }) => (
                <div key={item.id} className="mt-2 space-y-1">
                  {p.query && <p className="break-words text-xs">{p.query}</p>}
                  <EvidenceLinks observations={view.observations} ids={item.observationIds} />
                </div>
              ))}
            </details>
            {issue.kind === 'review' && (
              <Button
                type="button"
                size="sm"
                disabled={disabled}
                onClick={() => save({ type: 'answer', questionId: issue.id, choice: 'Expected change', note: '' })}
              >
                Request a fresh scenario review
              </Button>
            )}
          </section>
        )
      })}
    </div>
  )
}
