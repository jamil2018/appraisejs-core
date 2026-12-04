'use client'

import { useActionState } from 'react'
import { useRouter } from 'next/navigation'

import Link from 'next/link'

import { Button } from '@/components/ui/button'
import type { BranchActionResult, BranchCard } from '@/services/github-setup/branch-changes'
import type { LandCard } from '@/services/github-setup/land-rehearsal'

import { LandReviewCard } from './land-review-card'

type ApprovedScenario = {
  scenarioRevisionId: string
  title: string
  intent: string[]
  href: string
}
type Changes =
  | { status: 'ready'; scenarios: ApprovedScenario[]; setupHref: string }
  | { status: 'empty' }
  | { status: 'blocked'; issues: { scenarioId: string; reason: string }[] }

const branchStatus: Record<BranchCard['state'], string> = {
  unconnected: 'Connect this checkout in Integrations to check its branch.',
  unavailable: 'GitHub branch status is unavailable. Recheck the account and checkout in Integrations.',
  equal: 'The local and GitHub branch tips match.',
  ahead: 'This checkout has commits ahead of the GitHub branch.',
  behind: 'The GitHub branch is ahead of this checkout.',
  diverged: 'The local and GitHub branches have diverged.',
  unknown: 'Branch history is unavailable in this checkout. The branch comparison could not be verified.',
  unpublished: 'This branch is local only.',
}

function BranchChanges({
  card,
  setupHref,
  apply,
}: {
  card: BranchCard
  setupHref: string
  apply: (form: FormData) => Promise<BranchActionResult>
}) {
  const router = useRouter()
  const [result, submit, pending] = useActionState(async (_: BranchActionResult | null, form: FormData) => {
    const response = await apply(form)
    router.refresh()
    return response
  }, null)
  return (
    <section aria-label="GitHub branch" className="space-y-2 border-b pb-4">
      <h3 className="text-sm font-medium">GitHub branch</h3>
      {card.branch && (
        <p className="break-words text-sm">
          {card.branch} → {card.base}
        </p>
      )}
      <p role="status" className="text-sm">
        {branchStatus[card.state]}
      </p>
      {card.dirty && (
        <p className="text-sm">Uncommitted changes are present. Commit them in your checkout before pushing.</p>
      )}
      {card.blocked && (
        <p className="text-sm">
          {card.blocked === 'base-branch'
            ? 'Choose a feature branch for a push or pull request.'
            : card.blocked === 'protected'
              ? 'This branch is protected.'
              : 'The checkout does not contain a verified change on top of the current base. Review the branch and base in Git.'}
        </p>
      )}
      {card.held && <p className="text-sm">Branch writes are unavailable for this connection.</p>}
      {card.claimed && (
        <p className="text-sm">This branch review already has a confirmation. Refresh to check the current result.</p>
      )}
      {card.pull && card.repository && (
        <Link
          className="app-focus inline-block text-sm text-info underline"
          href={`https://github.com/${card.repository}/pull/${card.pull}`}
        >
          View PR
        </Link>
      )}
      {(card.state === 'unconnected' || card.state === 'unavailable') && (
        <Link className="app-focus inline-block text-sm text-info underline" href={setupHref}>
          GitHub setup
        </Link>
      )}
      {card.next && (
        <form action={submit} className="space-y-2">
          <p className="text-sm">
            {card.next === 'push'
              ? 'Push the commits on this branch. Opening a pull request is a separate action.'
              : 'Open a draft pull request from this branch to the selected base.'}
          </p>
          <Button
            type="submit"
            name="confirmation"
            value={card.next}
            disabled={pending || result?.status === 'unknown' || result?.status === 'stale'}
          >
            {pending ? 'Checking GitHub…' : card.next === 'push' ? 'Push branch' : 'Open PR'}
          </Button>
        </form>
      )}
      {(card.claimed || result?.status === 'unknown' || result?.status === 'stale') && (
        <Button variant="outline" type="button" onClick={() => window.location.reload()}>
          Check branch status
        </Button>
      )}
      {result?.status === 'pushed' && (
        <p role="status" className="text-sm">
          GitHub now matches the reviewed branch.
        </p>
      )}
      {result?.status === 'opened' && (
        <p role="status" className="text-sm">
          Draft pull request verified.
        </p>
      )}
      {result?.status === 'stale' && (
        <p role="alert" className="text-sm">
          The branch review changed. Check the current state before confirming again.
        </p>
      )}
      {result?.status === 'unknown' && (
        <p role="alert" className="text-sm">
          The outcome could not be verified. Check the current branch or pull request.
        </p>
      )}
    </section>
  )
}

export function ChangesPanel({
  changes,
  authoringHref,
  branch,
  setupHref,
  applyBranch,
  land,
  landEndpoint,
}: {
  changes: Changes
  authoringHref: string
  branch: BranchCard
  setupHref: string
  applyBranch: (form: FormData) => Promise<BranchActionResult>
  land: LandCard
  landEndpoint: string
}) {
  const ready = changes.status === 'ready'
  return (
    <aside className="app-surface min-w-0 space-y-4 rounded-xl border p-4" aria-labelledby="changes-heading">
      <h2 id="changes-heading" className="text-lg font-semibold">
        Changes
      </h2>
      <BranchChanges card={branch} setupHref={setupHref} apply={applyBranch} />
      <LandReviewCard initial={land} endpoint={landEndpoint} />
      {changes.status === 'ready' ? (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Approved tests in this export</h3>
          <ul className="divide-y">
            {changes.scenarios.map(({ scenarioRevisionId, title, intent, href }) => (
              <li key={scenarioRevisionId} className="space-y-1 py-2">
                <Link className="app-focus block break-words text-sm text-info underline" href={href}>
                  {title}
                </Link>
                <ol className="list-decimal space-y-1 break-words pl-5 text-sm text-muted-foreground">
                  {intent.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
        </div>
      ) : changes.status === 'empty' ? (
        <p role="status">No approved test changes are ready to export.</p>
      ) : (
        <div className="space-y-2">
          <p role="status">Export blocked. Review the current scenarios and preparation.</p>
          <ul className="list-disc space-y-2 break-words pl-5 text-sm">
            {changes.issues.map(({ scenarioId, reason }, index) => (
              <li key={index}>
                {reason}
                <details>
                  <summary className="app-focus cursor-pointer text-xs text-muted-foreground">Record ID</summary>
                  <code className="break-all text-xs">{scenarioId}</code>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
      <dl className="space-y-1 border-t pt-3 text-sm">
        <div>
          <dt className="font-medium">Export validation</dt>
          <dd className="text-muted-foreground">
            {ready
              ? 'Approved preparation matches the current cases and passed export checks.'
              : 'An export could not be validated.'}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Test execution</dt>
          <dd className="text-muted-foreground">Not run as part of this review.</dd>
        </div>
      </dl>
      <Button
        variant="outline"
        nativeButton={false}
        render={<Link href={changes.status === 'ready' ? changes.setupHref : authoringHref} />}
      >
        {ready ? 'Set up CI' : 'Open scenarios'}
      </Button>
    </aside>
  )
}
