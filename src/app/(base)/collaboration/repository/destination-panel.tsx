'use client'

import {
  ArrowRight,
  Check,
  ChevronLeft,
  ExternalLink,
  FolderGit2,
  GitBranch,
  GitFork,
  LoaderCircle,
  Search,
} from 'lucide-react'
import Link from 'next/link'
import { useEffectEvent, useEffect, useState, useTransition } from 'react'
import {
  browseFolder,
  forgetGithub,
  githubProjects,
  inspectDestination,
  saveDestination,
} from '@/actions/automation-repository/actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { withProjectScope } from '@/lib/project-scope'
import type { Connection, Destination } from '@/services/automation-repository/types'

type Account = { login: string; repositories: { name: string; branch: string }[] }
const githubErrors: Record<string, string> = {
  cancelled: 'GitHub setup was cancelled. You can try again whenever you’re ready.',
  pending: 'GitHub is waiting for installation approval. Try again after the owner approves access.',
  failed: 'GitHub could not finish connecting. Check the app permissions and try again.',
}
type Result<T> = { success: true; data: T } | { success: false; error: string }
const link = 'app-focus inline-flex items-center gap-1 rounded text-sm font-medium text-primary hover:underline'
const muted = 'text-sm leading-6 text-muted-foreground'
const label = 'grid min-w-0 gap-1.5 text-sm font-medium'

export function DestinationPanel({
  projectId,
  projectName,
  connection,
  githubResult,
}: {
  projectId: string
  projectName: string
  connection: Connection
  githubResult?: string
}) {
  const [mode, setMode] = useState<Destination['kind'] | undefined>(
    githubResult &&
      (githubResult === 'connected' || Object.hasOwn(githubErrors, githubResult)) &&
      connection.destination?.kind !== 'local'
      ? 'github'
      : undefined,
  )
  const [path, setPath] = useState('')
  const [target, setTarget] = useState<Destination>()
  const [subfolder, setSubfolder] = useState(true)
  const [confirm, setConfirm] = useState(false)
  const [account, setAccount] = useState<Account>()
  const [query, setQuery] = useState('')
  const [error, setError] = useState(
    githubResult && Object.hasOwn(githubErrors, githubResult) ? githubErrors[githubResult] : '',
  )
  const [busy, begin] = useTransition()
  const active = mode === 'github' ? null : connection.destination
  const reconnecting = mode === 'github' && connection.destination?.kind === 'github'
  function loadedAccount(value: Account) {
    if (reconnecting) {
      if (!value.repositories.some(repo => repo.name === connection.destination?.repository)) {
        setError('This account cannot see the connected repository. Check GitHub access and try again.')
        return
      }
      reset()
    } else setAccount(value)
  }
  function run<T>(task: () => Promise<Result<T>>, done: (value: T) => void) {
    setError('')
    begin(async () => {
      try {
        const result = await task()
        if (result.success) done(result.data)
        else setError(result.error)
      } catch {
        setError('The connection was interrupted. Refresh before retrying.')
      }
    })
  }
  function reset() {
    setTarget(undefined)
    setMode(undefined)
    setConfirm(false)
    setError('')
  }
  function select(value: Destination) {
    setTarget(value)
    setSubfolder(Boolean(value.directory))
  }
  const onReturn = useEffectEvent(loadedAccount)
  useEffect(() => {
    if (githubResult !== 'connected' || connection.destination?.kind === 'local') return
    let live = true
    githubProjects(projectId)
      .then(result => {
        if (!live) return
        if (result.success) onReturn(result.data)
        else setError(result.error)
      })
      .catch(() => {
        if (live) setError('Could not load repositories. Try again.')
      })
    return () => {
      live = false
    }
  }, [githubResult, connection.destination, projectId])

  function connectGithub(manage = false, signin = false) {
    setMode('github')
    setAccount(undefined)
    setQuery('')
    setError('')
    begin(async () => {
      try {
        const params = new URLSearchParams({ project: projectId, manage: manage ? '1' : '0' })
        if (signin) params.set('mode', 'signin')
        const response = await fetch('/api/automation-repository/github?' + params, { method: 'POST' })
        const result = await response.json()
        if (!response.ok) {
          setError(result.error || 'Could not start GitHub setup.')
          return
        }
        if (result.account) {
          loadedAccount(result.account)
          return
        }
        const url = new URL(result.url)
        if (
          url.origin !== 'https://appraisejs-github-auth.hasnatjamil2018.workers.dev' ||
          url.pathname !== '/github/start'
        )
          throw new Error('Invalid GitHub address')
        window.location.assign(url.href)
      } catch {
        setError('Could not open GitHub. Check your connection and try again.')
      }
    })
  }
  const location = target
    ? { ...target, directory: subfolder ? target.directory.trim().replace(/\/+$/, '') : '' }
    : null
  const access = (
    <button className={link} onClick={() => connectGithub(true)}>
      Manage repository access <ExternalLink className="size-3.5" />
    </button>
  )
  return (
    <section
      className="app-surface min-w-0 space-y-5 rounded-2xl p-5 sm:p-6"
      aria-labelledby="destination-heading"
      aria-busy={busy}
    >
      <div className="space-y-1">
        <h2 id="destination-heading" className="text-lg font-semibold tracking-tight">
          {active
            ? 'Automation repository'
            : target
              ? 'Where should your tests live?'
              : mode === 'local'
                ? 'Choose a local Git repository'
                : mode === 'github'
                  ? account
                    ? 'Choose a repository'
                    : 'Connect GitHub'
                  : 'Connect a repository'}
        </h2>
        <p className={muted}>
          {active
            ? 'Commits include only the automation files you review.'
            : target
              ? 'Choose the root for a dedicated repository or a folder alongside application code.'
              : mode === 'github'
                ? account
                  ? 'Choose where to publish automation for ' + projectName + '.'
                  : 'Choose which repositories AppraiseJS can access on GitHub. You’ll return here to pick one for ' +
                    projectName +
                    '.'
                : 'Save ' +
                  projectName +
                  ' tests and portable project definitions in Git. You can use a different repository from the application you test.'}
        </p>
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {active ? (
          <>
            <div className="flex items-start gap-3 rounded-xl border bg-muted/30 p-4">
              <FolderGit2 className="mt-0.5 size-5 shrink-0 text-primary" />
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-success">
                  {active.kind === 'github' ? 'GitHub' : 'Local Git'} · Connected
                </p>
                <p className="break-all font-medium">{active.repository}</p>
                <p className="flex flex-wrap items-center gap-2 break-all text-sm text-muted-foreground">
                  <GitBranch className="size-4" />
                  {active.branch} · {active.directory ? active.directory + '/' : 'Repository root'}
                </p>
                {connection.commit && (
                  <p className={muted}>
                    Last automation commit <code>{connection.commit.slice(0, 8)}</code>
                  </p>
                )}
              </div>
            </div>
            {confirm ? (
              <div role="group" aria-label="Confirm disconnect" className="space-y-3">
                <p className="text-sm">
                  Disconnect from {projectName}? Your files, commits and AppraiseJS tests will stay where they are.
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setConfirm(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => run(() => saveDestination(projectId, connection.revision, null), reset)}
                  >
                    Confirm disconnect
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  nativeButton={false}
                  render={<Link href={withProjectScope('/collaboration/changes', projectId)} />}
                >
                  Review changes <ArrowRight />
                </Button>
                {active.kind === 'github' && (
                  <a
                    className={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    href={'https://github.com/' + active.repository}
                  >
                    Open on GitHub <ExternalLink className="size-3.5" />
                  </a>
                )}
                <Button className="sm:ml-auto" variant="ghost" onClick={() => setConfirm(true)}>
                  Disconnect
                </Button>
              </div>
            )}
          </>
        ) : target && location ? (
          <>
            <div className="space-y-1 rounded-xl border bg-muted/30 p-3 text-sm">
              <p className="break-all font-medium">{target.repository}</p>
              {target.kind === 'local' ? (
                <p className={muted}>Checked-out branch · {target.branch}</p>
              ) : (
                <label className={label}>
                  Branch
                  <Input
                    value={target.branch}
                    onChange={event => setTarget({ ...target, branch: event.target.value })}
                  />
                </label>
              )}
            </div>
            <div className="grid gap-2">
              {['Repository root', 'Subdirectory'].map((name, index) => (
                <label
                  key={name}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm has-[:checked]:border-primary"
                >
                  <input
                    type="radio"
                    name="layout"
                    checked={subfolder === Boolean(index)}
                    onChange={() => {
                      setSubfolder(Boolean(index))
                      if (index && !target.directory) setTarget({ ...target, directory: 'automation' })
                    }}
                  />
                  {name}
                </label>
              ))}
            </div>
            {subfolder && (
              <label className={label}>
                Automation directory
                <Input
                  value={target.directory}
                  placeholder="packages/e2e"
                  onChange={event => setTarget({ ...target, directory: event.target.value })}
                />
              </label>
            )}
            <p className={muted}>
              Preview ·{' '}
              <code className="break-all">
                {target.repository}/{location.directory && location.directory + '/'}
              </code>
            </p>
            <p className={muted}>Connecting saves this destination only. Review and commit files in Changes.</p>
            <Button
              disabled={!target.branch.trim() || (subfolder && !location.directory)}
              onClick={() => run(() => saveDestination(projectId, connection.revision, location), reset)}
            >
              Connect repository
            </Button>
          </>
        ) : mode === 'local' ? (
          <>
            <label className={label}>
              Repository folder
              <div className="flex flex-wrap gap-2">
                <Input
                  className="min-w-36 flex-1"
                  value={path}
                  onChange={event => setPath(event.target.value)}
                  placeholder="Absolute path to your Git checkout"
                />
                <Button
                  variant="outline"
                  onClick={() =>
                    run(
                      () => browseFolder(projectId),
                      value => {
                        if (value) setPath(value)
                      },
                    )
                  }
                >
                  Browse…
                </Button>
              </div>
            </label>
            <p className={muted}>Choose the root of a trusted Git checkout on this computer. No remote is required.</p>
            <Button
              disabled={!path.trim()}
              onClick={() => run(() => inspectDestination(projectId, 'local', path), select)}
            >
              Check repository <ArrowRight />
            </Button>
          </>
        ) : mode === 'github' ? (
          <>
            {account ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1 text-sm">
                    <Check className="size-4 text-success" /> {account.login}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => run(() => githubProjects(projectId), loadedAccount)}
                  >
                    Refresh repositories
                  </Button>
                </div>
                <label className="relative block">
                  <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
                  <Input
                    aria-label="Find repository"
                    placeholder="Find a repository"
                    className="pl-9"
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                  />
                </label>
                <div className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                  {account.repositories
                    .filter(repo => repo.name.toLowerCase().includes(query.toLowerCase()))
                    .map(repo => (
                      <button
                        className="app-focus flex w-full items-center justify-between gap-2 p-3 text-left text-sm hover:bg-muted"
                        key={repo.name}
                        onClick={() =>
                          run(() => inspectDestination(projectId, 'github', repo.name, repo.branch), select)
                        }
                      >
                        <span className="break-all">{repo.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{repo.branch}</span>
                      </button>
                    ))}
                  {!account.repositories.some(repo => repo.name.toLowerCase().includes(query.toLowerCase())) && (
                    <p className="p-3 text-sm">No matching repositories. Check access and refresh.</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-4">
                  {access}
                  <a className={link} href="https://github.com/new" target="_blank" rel="noopener noreferrer">
                    Create repository on GitHub <ExternalLink className="size-3.5" />
                  </a>
                </div>
              </>
            ) : !busy && error ? (
              <Button onClick={() => connectGithub(true)}>Try GitHub again</Button>
            ) : (
              <p role="status" className={muted}>
                Connecting to GitHub…
              </p>
            )}
          </>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                {
                  kind: 'github',
                  title: 'GitHub',
                  Icon: GitFork,
                  detail: 'Choose a repository you can access on GitHub.',
                },
                {
                  kind: 'local',
                  title: 'Local Git',
                  Icon: FolderGit2,
                  detail: 'Choose an existing Git folder on this computer.',
                },
              ] as const
            ).map(({ kind, title, Icon, detail }) => (
              <button
                key={kind}
                className="app-focus group flex min-w-0 flex-col items-start gap-2 rounded-xl border bg-background/50 p-4 text-left transition-colors hover:border-primary/60 hover:bg-muted"
                onClick={() => (kind === 'github' ? connectGithub() : setMode(kind))}
              >
                <Icon className="mb-2 size-6 text-primary" />
                <span className="font-semibold">{title}</span>
                <span className={muted}>{detail}</span>
                <span className="mt-auto flex items-center gap-1 pt-3 text-sm font-medium text-primary">
                  {kind === 'local' ? 'Choose folder' : 'Connect GitHub'} <ArrowRight className="size-4" />
                </span>
              </button>
            ))}
          </div>
        )}
        {!active && !target && !account && (!mode || (mode === 'github' && !busy)) && (
          <button className={link} onClick={() => connectGithub(true, true)}>
            Already installed AppraiseJS? Sign in with GitHub
          </button>
        )}
        {mode && !active && (
          <div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (target) {
                  setTarget(undefined)
                  setError('')
                } else reset()
              }}
            >
              <ChevronLeft /> Back
            </Button>
          </div>
        )}
        {(account || active?.kind === 'github') && (
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">GitHub account on this computer</summary>
            {active && (
              <Button
                className="mt-3"
                variant="outline"
                onClick={() => {
                  setAccount(undefined)
                  connectGithub(true)
                }}
              >
                Reconnect GitHub
              </Button>
            )}
            <p className="my-2">
              Forgetting this sign-in affects all projects. Repository connections and GitHub permissions stay in place.
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                run(
                  () => forgetGithub(projectId),
                  () => {
                    setAccount(undefined)
                    reset()
                  },
                )
              }
            >
              Forget saved GitHub sign-in
            </Button>
          </details>
        )}
      </fieldset>
      {busy && mode !== 'github' && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          Checking repository…
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
