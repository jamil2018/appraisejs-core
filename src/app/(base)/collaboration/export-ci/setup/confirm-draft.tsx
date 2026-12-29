'use client'

import { useActionState } from 'react'

import { Button } from '@/components/ui/button'

type DraftState =
  { error: string } | { number: string; branch: string; commit: string; status: 'draft' | 'base-changed' } | null

export function ConfirmDraft({
  repository,
  action,
  localCli,
}: {
  repository: string
  localCli: boolean
  action: (previous: DraftState, formData: FormData) => Promise<DraftState>
}) {
  const [result, submit, pending] = useActionState(action, null)
  return (
    <form action={submit} className="space-y-2">
      <h2 className="text-lg font-semibold">GitHub draft pull request</h2>
      <p>
        Destination <code>{repository}</code>. Confirm to publish the reviewed files on a new setup branch and open a
        draft pull request. The workflow runs on every push, daily at 03:17 UTC and when you start it manually.
      </p>
      {result && 'number' in result ? (
        result.status === 'base-changed' ? (
          <div role="alert" className="space-y-2 break-all">
            <p className="font-medium">Needs review: the GitHub base changed</p>
            <p>
              <a className="underline" href={`https://github.com/${repository}/pull/${result.number}`}>
                Open draft #{result.number} on GitHub
              </a>{' '}
              to compare its base with the reviewed changes before proceeding.
            </p>
          </div>
        ) : (
          <div role="status" className="space-y-2 break-all">
            <p>
              Draft #{result.number} verified for {repository}. The workflow has not been run by this setup.
            </p>
            <a className="app-focus underline" href={`https://github.com/${repository}/pull/${result.number}`}>
              View PR
            </a>
          </div>
        )
      ) : (
        <Button type="submit" name="confirmation" value="CREATE_DRAFT_SETUP_PR" disabled={pending}>
          {pending ? 'Checking GitHub…' : localCli ? 'Create setup PR' : 'Confirm draft setup PR'}
        </Button>
      )}
      {result && 'number' in result && (
        <details>
          <summary className="app-focus cursor-pointer font-medium">Exact draft revision</summary>
          <p className="break-all text-sm">
            Setup branch <code>{result.branch}</code> at <code>{result.commit}</code>.
          </p>
        </details>
      )}
      {result && 'error' in result ? <p role="alert">{result.error}</p> : null}
    </form>
  )
}
