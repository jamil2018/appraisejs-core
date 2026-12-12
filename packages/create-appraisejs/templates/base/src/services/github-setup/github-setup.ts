import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

const exec = promisify(execFile)
const slugPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}$/i
const login = z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}$/i)
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const systemPath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'

export function validBranch(value: string) {
  return (
    value.length > 0 &&
    value.length <= 160 &&
    /^[a-z0-9_][a-z0-9_./-]*$/i.test(value) &&
    !value.includes('..') &&
    value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock'))
  )
}

const branchName = z.string().refine(validBranch)
const repositoryName = z.string().regex(slugPattern)
const githubSetupInput = z
  .object({
    repositoryUrl: z
      .string()
      .trim()
      .regex(/^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}\/?$/i),
    account: z.union([login, z.literal('')]),
    branch: z.union([branchName, z.literal('')]),
  })
  .strict()

export const githubSetupPreference = z
  .object({
    repository: repositoryName,
    repositoryId: id,
    account: login,
    accountId: id,
    branch: branchName,
    checkout: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()

export type GithubSetupPreference = z.infer<typeof githubSetupPreference>

type CommandResult =
  | { status: 'ok'; stdout: string }
  | { status: 'missing' | 'no-match' | 'signin' | 'not-found' | 'denied' | 'conflict' | 'failed' }

async function run(
  bin: string,
  args: string[],
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<CommandResult> {
  try {
    const { stdout } = await exec(bin, args, {
      cwd,
      env: { NODE_ENV: 'production', ...env },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4_000,
      killSignal: 'SIGKILL',
      maxBuffer: 24_576,
    })
    return { status: 'ok', stdout: stdout.replace(/\r?\n$/, '') }
  } catch (error) {
    const { code, stderr } = error as { code?: string | number; stderr?: string }
    if (code === 'ENOENT') return { status: 'missing' }
    if (bin.endsWith('/git')) return { status: code === 1 ? 'no-match' : 'failed' }
    // Classify the CLI response and discard it. Neither raw stdout nor stderr is a user message.
    if (/\bHTTP 401\b|gh auth login/i.test(stderr ?? '')) return { status: 'signin' }
    if (/\bHTTP 404\b/i.test(stderr ?? '')) return { status: 'not-found' }
    if (/\bHTTP 403\b/i.test(stderr ?? '')) return { status: 'denied' }
    if (/\bHTTP 409\b/i.test(stderr ?? '')) return { status: 'conflict' }
    return { status: 'failed' }
  }
}

function readJson<T>(output: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(output))
  } catch {
    return null
  }
}

const accountSchema = z.object({ login, id }).strict()
const repoSchema = z
  .object({
    id,
    full_name: repositoryName,
    private: z.boolean(),
    default_branch: z.string(),
    push: z.boolean().nullable(),
    archived: z.boolean(),
    disabled: z.boolean(),
  })
  .strict()
const branchSchema = z.object({ name: branchName, sha }).strict()
type Problem = { ok: false; message: string }
type Preview = {
  ok: true
  preference: GithubSetupPreference
  defaultBranch: string
  visibility: 'Private' | 'Public'
  access: 'push-reported' | 'read-only' | 'unknown'
  matchesCheckout: boolean
  base: string
}
const fail = (message: string): Problem => ({ ok: false, message })

function githubLocation(url: string) {
  return url
    .slice('https://github.com/'.length)
    .replace(/\/$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
}

const checkoutEnvironment = {
  PATH: systemPath,
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_ALLOW_PROTOCOL: '',
}

function checkoutGit(path: string) {
  return (...args: string[]) => run('/usr/bin/git', ['--no-optional-locks', ...args], path, checkoutEnvironment)
}

type CheckoutGit = ReturnType<typeof checkoutGit>
const gitText = (result: CommandResult) => (result.status === 'ok' ? result.stdout : '')

async function checkCheckoutRoot(path: string, git: CheckoutGit) {
  if ((await realpath(path).catch(() => '')) !== path)
    return fail('Open AppraiseJS on the host that has the registered checkout.')
  const root = await git('rev-parse', '--show-toplevel')
  if (root.status === 'missing') return fail('Install Git on the AppraiseJS host, then recheck.')
  if (gitText(root) !== path) return fail('Register the local Git repository root before checking GitHub.')
  return null
}

function originRepository(origin: string) {
  // Only recognize a single, credential-free GitHub URL. Never render arbitrary config values.
  const value = /^([^\0\r\n]+)\0$/.exec(origin)?.[1]
  const repository = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+)\/?$/i.exec(
    value ?? '',
  )?.[1]
  const candidate = repository?.replace(/\.git$/i, '').toLowerCase() ?? ''
  return { originPresent: Boolean(value), repository: slugPattern.test(candidate) ? candidate : null }
}

function localBranch(value: string) {
  const branch = /^refs\/heads\/(.+)$/.exec(value)?.[1] ?? ''
  return validBranch(branch) ? branch : null
}

async function originUpstream(git: CheckoutGit, branch: string | null) {
  if (!branch) return null
  const [remote, merge] = await Promise.all([
    git('config', '--local', '--no-includes', '--get-all', 'branch.' + branch + '.remote'),
    git('config', '--local', '--no-includes', '--get-all', 'branch.' + branch + '.merge'),
  ])
  return gitText(remote) === 'origin' ? /^refs\/heads\/(.+)$/.exec(gitText(merge))?.[1] : null
}

async function checkoutStamp(path: string, gitDir: string) {
  if (!gitDir) return null
  const dirs = await Promise.all([stat(path), stat(gitDir)]).catch(() => null)
  if (!dirs) return null
  return createHash('sha256')
    .update(JSON.stringify([path, gitDir, dirs.map(dir => [dir.dev, dir.ino])]))
    .digest('hex')
}

async function checkoutRefs(git: CheckoutGit) {
  const [origin, head, current, directory, remoteHead] = await Promise.all([
    git('config', '--local', '--no-includes', '--null', '--get-all', 'remote.origin.url'),
    git('rev-parse', '--verify', 'HEAD^{commit}'),
    git('symbolic-ref', '--quiet', 'HEAD'),
    git('rev-parse', '--absolute-git-dir'),
    git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'),
  ])
  return {
    ...originRepository(gitText(origin)),
    head: sha.safeParse(gitText(head)).data ?? null,
    branch: localBranch(gitText(current)),
    gitDir: gitText(directory),
    originHead: /^refs\/remotes\/origin\/(.+)$/.exec(gitText(remoteHead))?.[1],
  }
}

export async function inspectLocalCheckout(path: string) {
  const git = checkoutGit(path)
  const problem = await checkCheckoutRoot(path, git)
  if (problem) return problem
  const { originHead, ...refs } = await checkoutRefs(git)
  const stamp = await checkoutStamp(path, refs.gitDir)
  if (!stamp) return fail('The registered Git checkout is unavailable.')
  const tracked = (await originUpstream(git, refs.branch)) ?? originHead ?? ''
  return { ok: true as const, ...refs, stamp, tracked: validBranch(tracked) ? tracked : null }
}

export async function localCheckout(path: string, repository: string, expectedStamp?: string) {
  const found = await inspectLocalCheckout(path)
  if (!found.ok) return found
  if (expectedStamp && expectedStamp !== found.stamp)
    return fail('The registered checkout changed. Open Repository and recheck the GitHub connection.')
  if (!found.originPresent) return fail('Set a single origin URL in this checkout before rechecking.')
  if (found.repository !== repository)
    return fail('The GitHub URL does not match this checkout’s origin. Enter the URL for this project.')
  if (!found.head)
    return fail('This checkout has no committed base. Open a checkout with an existing commit and recheck.')
  return { ok: true as const, head: found.head, stamp: found.stamp, branch: found.branch }
}

export async function githubCliExecutable(configured = process.env.APPRAISE_GITHUB_CLI_PATH) {
  const paths = configured === undefined ? systemPath.split(':').map(path => path + '/gh') : [configured]
  for (const path of paths) {
    if (!isAbsolute(path)) return null
    const executable = await realpath(path).catch(() => null)
    if (!executable) continue
    const metadata = await stat(executable).catch(() => null)
    if (metadata?.isFile() && (metadata.mode & 0o111) !== 0) return executable
  }
  return null
}

function cliProblem(
  status: Exclude<CommandResult, { status: 'ok' }>['status'],
  resource: 'account' | 'repository' | 'branch',
) {
  switch (status) {
    case 'missing':
      return fail('Install GitHub CLI on the computer running AppraiseJS, then recheck.')
    case 'signin':
      return fail(
        'The GitHub CLI session is signed out, expired, or revoked. On the AppraiseJS host, run gh auth login --hostname github.com, then recheck.',
      )
    case 'not-found':
      if (resource === 'account') return fail('GitHub could not verify the active CLI account on this host.')
      return fail(
        resource === 'branch'
          ? 'GitHub could not verify a committed base on that branch. Check the branch and repository access.'
          : 'GitHub could not find the repository for this account. Check the URL and private repository access.',
      )
    case 'denied':
      return fail('GitHub denied or rate-limited this check. Verify the active account’s access and recheck.')
    case 'conflict':
      return fail('GitHub has no usable base for this repository yet. Check its default branch.')
    default:
      return fail(
        'AppraiseJS could not verify the GitHub response from this host. Check GitHub CLI and the host connection, then recheck.',
      )
  }
}

export function githubCliEnvironment(host: { HOME?: string; XDG_CONFIG_HOME?: string; GH_CONFIG_DIR?: string }) {
  return {
    PATH: systemPath,
    LC_ALL: 'C',
    HOME: host.HOME,
    ...(host.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: host.XDG_CONFIG_HOME } : {}),
    ...(host.GH_CONFIG_DIR ? { GH_CONFIG_DIR: host.GH_CONFIG_DIR } : {}),
    GH_HOST: 'github.com',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
}

/** Review-only. The CLI uses its own saved session and receives no inherited token overrides. */
export async function checkGithubSetup(
  project: ActiveProjectContext,
  input: unknown,
  saved: GithubSetupPreference | null,
  host: {
    APPRAISE_GITHUB_CLI_ENABLED?: string
    APPRAISE_GITHUB_CLI_PATH?: string
    HOME?: string
    XDG_CONFIG_HOME?: string
    GH_CONFIG_DIR?: string
  } = {
    APPRAISE_GITHUB_CLI_ENABLED: process.env.APPRAISE_GITHUB_CLI_ENABLED,
    APPRAISE_GITHUB_CLI_PATH: process.env.APPRAISE_GITHUB_CLI_PATH,
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
  },
): Promise<Problem | Preview> {
  if (host.APPRAISE_GITHUB_CLI_ENABLED !== '1')
    return fail(
      'GitHub CLI checks are off on this host. Start AppraiseJS on the checkout computer with APPRAISE_GITHUB_CLI_ENABLED=1, then recheck.',
    )
  const parsed = githubSetupInput.safeParse(input)
  if (!parsed.success)
    return fail(
      'Enter a clean https://github.com/owner/repository URL and a valid username or branch if you specify one.',
    )
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath)
    return fail('This project has no registered local checkout on the AppraiseJS host.')
  const repository = githubLocation(parsed.data.repositoryUrl)
  const checkout = await localCheckout(project.canonicalPath, repository)
  if (!checkout.ok) return checkout
  if (host.APPRAISE_GITHUB_CLI_PATH && !isAbsolute(host.APPRAISE_GITHUB_CLI_PATH))
    return fail('APPRAISE_GITHUB_CLI_PATH must be an absolute executable path.')
  const bin = await githubCliExecutable(host.APPRAISE_GITHUB_CLI_PATH)
  if (!bin) return cliProblem('missing', 'account')
  const env = githubCliEnvironment(host)
  // Do not run gh in a repository; its only permitted requests are fixed GET endpoints.
  const get = (endpoint: string, jq: string) =>
    run(bin, ['api', endpoint, '--hostname', 'github.com', '--method', 'GET', '--jq', jq], '/', env)
  const getAccount = () => get('user', '{id,login}')
  const actor = await getAccount()
  if (actor.status !== 'ok') return cliProblem(actor.status, 'account')
  const account = readJson(actor.stdout, accountSchema)
  if (!account) return cliProblem('failed', 'account')
  const expectedAccount = parsed.data.account || saved?.account
  if (expectedAccount && account.login.toLowerCase() !== expectedAccount.toLowerCase())
    return fail(
      `GitHub CLI is using ${account.login} on this host. Select the expected account in the CLI, then recheck.`,
    )
  if (saved && saved.account.toLowerCase() === account.login.toLowerCase() && saved.accountId !== account.id)
    return fail('The saved username now resolves to a different GitHub identity.')
  const result = await get(
    `repos/${repository}`,
    '{id,full_name,private,default_branch,push:.permissions.push,archived,disabled}',
  )
  if (result.status !== 'ok') return cliProblem(result.status, 'repository')
  const repo = readJson(result.stdout, repoSchema)
  if (
    !repo ||
    repo.full_name.toLowerCase() !== repository ||
    (saved?.repository.toLowerCase() === repository && saved.repositoryId !== repo.id)
  )
    return fail('GitHub returned a different repository identity. Verify the URL and checkout before rechecking.')
  if (repo.archived || repo.disabled) return fail('This GitHub repository is archived or disabled.')
  if (!validBranch(repo.default_branch))
    return fail('GitHub did not supply a supported default branch. Check the repository base.')
  const branch = parsed.data.branch || repo.default_branch
  const getBranch = (name: string) =>
    get(`repos/${repository}/branches/${encodeURIComponent(name)}`, '{name,sha:.commit.sha}')
  const defaultRef = await getBranch(repo.default_branch)
  if (defaultRef.status !== 'ok') return cliProblem(defaultRef.status, 'branch')
  if (readJson(defaultRef.stdout, branchSchema)?.name !== repo.default_branch) return cliProblem('failed', 'branch')
  const ref = branch === repo.default_branch ? defaultRef : await getBranch(branch)
  if (ref.status !== 'ok') return cliProblem(ref.status, 'branch')
  const base = readJson(ref.stdout, branchSchema)
  if (base?.name !== branch) return cliProblem('failed', 'branch')
  const lastActor = await getAccount()
  const lastAccount = lastActor.status === 'ok' ? readJson(lastActor.stdout, accountSchema) : null
  if (lastAccount?.id !== account.id || lastAccount.login !== account.login)
    return fail('The active GitHub CLI session changed during the check. Recheck before saving this setup.')
  const finalCheckout = await localCheckout(project.canonicalPath, repository)
  if (
    !finalCheckout.ok ||
    finalCheckout.head !== checkout.head ||
    finalCheckout.stamp !== checkout.stamp ||
    finalCheckout.branch !== checkout.branch
  )
    return fail('The checkout changed during the check. Recheck before saving this setup.')
  return {
    ok: true,
    preference: {
      repository: repo.full_name,
      repositoryId: repo.id,
      account: account.login,
      accountId: account.id,
      branch,
      checkout: checkout.stamp,
    },
    defaultBranch: repo.default_branch,
    visibility: repo.private ? 'Private' : 'Public',
    access: repo.push === null ? 'unknown' : repo.push ? 'push-reported' : 'read-only',
    matchesCheckout: checkout.head === base.sha,
    base: base.sha,
  }
}
