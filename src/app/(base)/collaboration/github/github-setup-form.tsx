'use client'

import Link from 'next/link'
import { useActionState, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { checkGithubSetup, GithubSetupPreference } from '@/services/github-setup/github-setup'

type Result = Awaited<ReturnType<typeof checkGithubSetup>> | null

export function GithubSetupForm({
  initial,
  defaults,
  check,
  exportHref,
  runsHref,
  showOptions,
}: {
  initial: GithubSetupPreference | null
  defaults: { repository: string | null; branch?: string }
  check: (previous: Result, data: FormData) => Promise<Result>
  exportHref: string
  runsHref: string
  showOptions: boolean
}) {
  const [account, setAccount] = useState(initial?.account ?? '')
  const [branch, setBranch] = useState(defaults.branch ?? '')
  const [changed, setChanged] = useState(false)
  const [result, submit, pending] = useActionState(async (previous: Result, data: FormData) => {
    const response = await check(previous, data)
    if (response?.ok) {
      setAccount(response.preference.account)
      setBranch(response.preference.branch)
    }
    setChanged(false)
    return response
  }, null)
  const current = result?.ok && !changed && !pending
  const repositoryUrl = defaults.repository ? 'https://github.com/' + defaults.repository : ''
  const link = 'app-focus text-sm text-primary underline underline-offset-4'

  return (
    <div className="min-w-0 space-y-3">
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className="font-medium">origin</span> · {defaults.repository}
      </p>
      <form action={submit} className="min-w-0 space-y-3">
        <p className="text-sm text-muted-foreground">
          Verify repository and branch reads with the GitHub CLI account signed in on this host.
        </p>
        <Button disabled={pending} type="submit">
          {pending
            ? 'Checking GitHub…'
            : initial || result?.ok
              ? 'Recheck GitHub read access'
              : showOptions
                ? 'Check and save setup'
                : 'Verify GitHub read access'}
        </Button>
        <details className="text-sm" open={showOptions || undefined}>
          <summary className="app-focus cursor-pointer rounded">Connection options</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="github-repository">GitHub repository URL</Label>
              <Input id="github-repository" name="repositoryUrl" value={repositoryUrl} readOnly />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="github-account">Expected GitHub username</Label>
              <Input
                id="github-account"
                name="account"
                disabled={pending}
                maxLength={39}
                value={account}
                placeholder="Use the signed-in account"
                onChange={event => {
                  setAccount(event.target.value)
                  setChanged(true)
                }}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="github-branch">Base branch</Label>
              <Input
                id="github-branch"
                name="branch"
                disabled={pending}
                maxLength={160}
                value={branch}
                placeholder="Use GitHub’s default branch"
                onChange={event => {
                  setBranch(event.target.value)
                  setChanged(true)
                }}
              />
            </div>
          </div>
        </details>
      </form>
      {result && !result.ok && !changed && !pending && (
        <p role="alert" className="text-sm [overflow-wrap:anywhere]">
          {result.message}
        </p>
      )}
      {current && (
        <div role="status" className="space-y-2 border-t pt-3 text-sm">
          <p className="font-medium">Repository and branch verified from this host.</p>
          <p className="[overflow-wrap:anywhere]">
            {result.preference.repository} · {result.visibility} · {result.preference.branch} ·{' '}
            {result.preference.account}
          </p>
          <p className="text-muted-foreground">
            {result.matchesCheckout
              ? 'Local HEAD matches the selected branch.'
              : 'Local HEAD differs from the selected branch.'}{' '}
            Write, pull request, and GitHub Actions permissions are checked separately.
          </p>
        </div>
      )}
      {!changed && !pending && !result && initial && (
        <p className="text-sm text-muted-foreground">Recheck to verify current access.</p>
      )}
      {(current || initial) && (
        <details className="text-sm">
          <summary className="app-focus cursor-pointer text-muted-foreground">GitHub &amp; CI links</summary>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            <Link className={link} prefetch={false} href={runsHref}>
              GitHub Actions status
            </Link>
            <Link className={link} prefetch={false} href={exportHref}>
              Open Export &amp; CI
            </Link>
          </div>
        </details>
      )}
    </div>
  )
}
