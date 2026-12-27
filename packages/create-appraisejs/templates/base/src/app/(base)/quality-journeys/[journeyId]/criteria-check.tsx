'use client'

import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { describeUnsupported, type CriteriaCheck } from '@/lib/quality-journey/designer'

export const checkableCriterionRequest =
  'Appraise can’t check this as written. Rewrite it as one click, typed entry or search, with the exact text that appears. If it belongs on another page Appraise explored, start it with that page, such as “On /cart, click …”. On a cart, checkout or account page, ask only for what is visible. If that isn’t possible, move it to risks.'

export function UnsupportedCriteria({ check, children }: { check: CriteriaCheck; children?: ReactNode }) {
  return (
    <section
      aria-label="Criteria Appraise can’t check"
      className="space-y-3 rounded-lg border border-warning-border bg-warning-surface p-3 text-sm [overflow-wrap:anywhere]"
    >
      <h3 className="font-medium">Appraise can’t check these criteria</h3>
      <ul className="list-disc space-y-1 ps-5">
        {check.unsupported.map((item, index) => (
          <li key={item.key ?? index}>
            {item.statement}
            {item.reason ? <p className="text-muted-foreground">{item.reason}</p> : null}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Each check starts on one page. It can click a control, type in a field, search or follow a link, then look for
        the text that appears. A criterion can name its page, such as “On /cart/empty, …”, if Appraise opened that page
        during exploration. On protected pages, such as a cart, checkout or account, it only checks what is visible.
      </p>
      {children}
    </section>
  )
}

function ChangeForm({
  initial = '',
  disabled,
  onSend,
}: {
  initial?: string
  disabled: boolean
  onSend: (feedback: string) => void
}) {
  return (
    <form
      className="space-y-2"
      onSubmit={event => {
        event.preventDefault()
        onSend(String(new FormData(event.currentTarget).get('feedback') ?? ''))
      }}
    >
      <Label className="text-xs text-muted-foreground" htmlFor="criteria-change">
        What should change?
      </Label>
      <Textarea id="criteria-change" name="feedback" defaultValue={initial} disabled={disabled} required />
      <p className="text-xs text-muted-foreground">
        The assistant prepares a new version for your review. Your earlier approval stays in the history.
      </p>
      <Button type="submit" size="sm" disabled={disabled}>
        Change criteria
      </Button>
    </form>
  )
}

/** Approved criteria without a usable design always keep a way back to review. */
export function ApprovedCriteriaChange({
  check,
  stuck,
  disabled,
  onSend,
}: {
  check?: CriteriaCheck
  stuck: boolean
  disabled: boolean
  onSend: (feedback: string) => void
}) {
  if (!stuck)
    return (
      <details className="space-y-3">
        <summary className="app-focus w-fit cursor-pointer rounded text-xs text-selection">Change the criteria</summary>
        <ChangeForm disabled={disabled} onSend={onSend} />
      </details>
    )
  if (check?.unsupported.length)
    return (
      <UnsupportedCriteria check={check}>
        <ChangeForm
          initial={[checkableCriterionRequest, ...check.unsupported.map(item => '- ' + describeUnsupported(item))].join(
            '\n',
          )}
          disabled={disabled}
          onSend={onSend}
        />
      </UnsupportedCriteria>
    )
  const pages = check?.pages?.join(', ')
  return (
    <div className="space-y-3">
      <p role="status" className="text-xs text-muted-foreground">
        {pages
          ? `Appraise can check these criteria on ${pages}, but this Journey was approved for ${check?.pages?.length === 1 ? 'another page' : 'other pages'}. Send them back for review, then approve them again.`
          : 'Appraise couldn’t find a way to check the approved criteria. Check that the feature is available to signed-out visitors, or change the criteria.'}
      </p>
      <ChangeForm
        initial={pages ? `Keep these criteria and check them on ${pages}.` : ''}
        disabled={disabled}
        onSend={onSend}
      />
    </div>
  )
}
