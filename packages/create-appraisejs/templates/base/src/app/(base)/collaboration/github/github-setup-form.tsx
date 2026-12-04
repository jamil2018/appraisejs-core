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
  check,
  exportHref,
}: {
  initial: GithubSetupPreference | null
  check: (previous: Result, data: FormData) => Promise<Result>
  exportHref: string
}) {
  const [repositoryUrl, setRepositoryUrl] = useState(initial ? 'https://github.com/' + initial.repository : '')
  const [account, setAccount] = useState(initial?.account ?? '')
  const [branch, setBranch] = useState(initial?.branch ?? '')
  const [result, submit, pending] = useActionState(async (previous: Result, data: FormData) => {
    const result = await check(previous, data)
    if (result?.ok) setBranch(result.preference.branch)
    return result
  }, null)
  const current =
    result?.ok &&
    ('https://github.com/' + result.preference.repository).toLowerCase() ===
      repositoryUrl
        .trim()
        .replace(/\/$/, '')
        .replace(/\.git$/i, '')
        .toLowerCase() &&
    result.preference.account.toLowerCase() === account.toLowerCase() &&
    result.preference.branch === branch

  return (
    <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,28rem)_minmax(0,24rem)]">
      <form action={submit} className="min-w-0 space-y-4">
        <div className="space-y-1">
          <Label htmlFor="github-repository">GitHub repository URL</Label>
          <Input
            id="github-repository"
            name="repositoryUrl"
            disabled={pending}
            type="url"
            required
            maxLength={160}
            value={repositoryUrl}
            onChange={event => setRepositoryUrl(event.target.value)}
            placeholder="https://github.com/owner/repository"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="github-account">Expected GitHub username</Label>
          <Input
            id="github-account"
            name="account"
            disabled={pending}
            required
            maxLength={39}
            value={account}
            onChange={event => setAccount(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="github-branch">Base branch</Label>
          <Input
            id="github-branch"
            name="branch"
            disabled={pending}
            maxLength={160}
            value={branch}
            onChange={event => setBranch(event.target.value)}
            placeholder="Use GitHub’s default branch"
          />
        </div>
        <Button disabled={pending} type="submit">
          {pending ? 'Checking on this host…' : initial || result ? 'Recheck and save' : 'Check and save setup'}
        </Button>
      </form>
      <section className="app-surface min-w-0 space-y-3 rounded-xl border p-4" aria-labelledby="github-preview">
        <h2 id="github-preview" className="text-lg font-semibold">
          Repository preview
        </h2>
        {result && !result.ok ? (
          <p role="alert">{result.message}</p>
        ) : result?.ok && current && !pending ? (
          <>
            <p role="status">Repository and branch verified from this host.</p>
            <dl className="space-y-2 break-words text-sm">
              <div>
                <dt className="font-medium">Repository</dt>
                <dd>
                  {result.preference.repository} · {result.visibility}
                </dd>
              </div>
              <div>
                <dt className="font-medium">Active account</dt>
                <dd>{result.preference.account}</dd>
              </div>
              <div>
                <dt className="font-medium">GitHub default branch</dt>
                <dd>{result.defaultBranch}</dd>
              </div>
              <div>
                <dt className="font-medium">Saved base branch</dt>
                <dd>{result.preference.branch}</dd>
              </div>
              <div>
                <dt className="font-medium">Repository access</dt>
                <dd>
                  {result.access === 'read-only'
                    ? 'Read-only access reported.'
                    : result.access === 'push-reported'
                      ? 'GitHub reports push access. Draft pull request permissions remain unverified.'
                      : 'Read access verified. GitHub did not report push access.'}
                </dd>
              </div>
            </dl>
            <p className="text-sm text-muted-foreground">
              {result.matchesCheckout
                ? 'The checkout matches the selected branch revision.'
                : 'The checkout and selected GitHub branch have different revisions.'}
            </p>
            <Button variant="outline" nativeButton={false} render={<Link href={exportHref} />}>
              Review Playwright export
            </Button>
          </>
        ) : (
          <p role="status">
            {pending
              ? 'Checking GitHub CLI and the checkout.'
              : result?.ok
                ? 'Inputs changed. Recheck the setup.'
                : initial
                  ? 'Saved preferences. Recheck to verify current access on this host.'
                  : 'Check the repository and expected account to see the branch and access preview.'}
          </p>
        )}
      </section>
    </div>
  )
}
