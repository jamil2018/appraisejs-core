'use client'

import { useActionState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'

import Link from 'next/link'

import { Button } from '@/components/ui/button'
import type { BranchActionResult, BranchCard } from '@/services/github-setup/branch-changes'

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

const blockedReason = {
  'base-branch': 'Choose a feature branch for a push or pull request.',
  protected: 'This branch is protected.',
  'base-history': 'The checkout lacks a verified change on top of the current base. Review the branch and base in Git.',
}

const actionCopy = {
  push: ['Push branch', 'Push the reviewed commits. Opening a pull request is a separate action.'],
  'open-pr': ['Open pull request', 'Open a draft pull request from this branch to the selected base.'],
}

const resultMessages = {
  pushed: 'GitHub now matches the reviewed branch.',
  opened: 'Draft pull request verified.',
  stale: 'The branch review changed. Check the current state before confirming again.',
  unknown: 'The outcome could not be verified. Check the current branch or pull request.',
}

const linkClass = 'app-focus inline-block text-sm text-info underline'

function BranchLinks({ card, setupHref }: { card: BranchCard; setupHref: string }) {
  if (card.pull && card.repository) {
    return (
      <Link className={linkClass} href={`https://github.com/${card.repository}/pull/${card.pull}`}>
        View PR
      </Link>
    )
  }
  return ['unconnected', 'unavailable'].includes(card.state) ? (
    <Link className={linkClass} href={setupHref}>
      Open Repository
    </Link>
  ) : null
}

function BranchIdentity({ card }: { card: BranchCard }) {
  if (!card.branch || !card.repository || !card.tips) return null
  return (
    <div className="space-y-1 break-words text-sm">
      <p className="font-medium">{card.repository}</p>
      <p>
        {card.branch} → {card.base}
      </p>
      <details className="text-muted-foreground">
        <summary className="app-focus cursor-pointer">Reviewed commits</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt>Local</dt>
          <dd className="break-all font-mono">{card.tips.local}</dd>
          <dt>On GitHub</dt>
          <dd className="break-all font-mono">{card.tips.remote ?? 'Unpublished'}</dd>
          <dt>Base</dt>
          <dd className="break-all font-mono">{card.tips.base}</dd>
        </dl>
      </details>
    </div>
  )
}

function BranchLimitations({ card }: { card: BranchCard }) {
  return (
    <>
      {card.dirty && (
        <p className="text-sm">Uncommitted changes are present. Commit them in your checkout before pushing.</p>
      )}
      {card.blocked && <p className="text-sm">{blockedReason[card.blocked]}</p>}
      {card.held && (
        <p className="text-sm">
          Branch actions are off on this host. Start AppraiseJS with APPRAISE_GITHUB_BRANCH_WRITE_ENABLED=1 to opt in.
        </p>
      )}
    </>
  )
}

function ConfirmBranchChange({
  next,
  submit,
  pending,
  status,
}: {
  next: BranchCard['next']
  submit: (form: FormData) => void
  pending: boolean
  status?: BranchActionResult['status']
}) {
  if (!next) return null
  const [label, description] = actionCopy[next]
  const disabled = pending || ['unknown', 'stale'].includes(String(status))
  return (
    <form action={submit} className="space-y-2">
      <p className="text-sm">{description}</p>
      <label className="flex items-start gap-2 text-sm">
        <input className="mt-1" type="checkbox" required disabled={disabled} />
        <span>I reviewed this branch, repository, and base, and authorize this change on GitHub.</span>
      </label>
      <Button type="submit" name="confirmation" value={next} disabled={disabled}>
        {pending ? 'Checking GitHub…' : label}
      </Button>
    </form>
  )
}

function BranchResult({ status, claimed }: { status?: BranchActionResult['status']; claimed?: boolean }) {
  const failed = ['unknown', 'stale'].includes(String(status))
  return (
    <>
      {claimed && (
        <p className="text-sm">This branch review already has a confirmation. Refresh to check the current result.</p>
      )}
      <BranchResultMessage status={status} />
      <BranchRecheck required={Boolean(claimed) || failed} />
    </>
  )
}

function BranchResultMessage({ status }: { status?: BranchActionResult['status'] }) {
  if (!status) return null
  const role = ['unknown', 'stale'].includes(status) ? 'alert' : 'status'
  return (
    <p role={role} className="text-sm">
      {resultMessages[status]}
    </p>
  )
}

function BranchRecheck({ required }: { required: boolean }) {
  if (!required) return null
  return (
    <Button variant="outline" type="button" onClick={() => window.location.reload()}>
      Check branch status
    </Button>
  )
}

export function BranchChanges({
  card,
  setupHref,
  children,
  apply,
}: {
  card: BranchCard
  setupHref: string
  children?: ReactNode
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
      <BranchIdentity card={card} />
      <p role="status" className="text-sm">
        {branchStatus[card.state]}
      </p>
      <BranchLimitations card={card} />
      {children}
      <BranchLinks card={card} setupHref={setupHref} />
      <ConfirmBranchChange next={card.next} submit={submit} pending={pending} status={result?.status} />
      <BranchResult status={result?.status} claimed={card.claimed} />
    </section>
  )
}
