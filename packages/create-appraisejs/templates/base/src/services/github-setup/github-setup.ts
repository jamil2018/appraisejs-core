import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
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
    account: login,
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
    return { status: 'ok', stdout: stdout.trim() }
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

function originPattern(repository: string) {
  const name = [...repository]
    .map(ch => (/[a-z]/.test(ch) ? `[${ch}${ch.toUpperCase()}]` : ch === '.' ? '\\.' : ch))
    .join('')
  return `^(https://github\\.com/|git@github\\.com:|ssh://git@github\\.com/)${name}(\\.git)?/?$`
}

const checkoutEnvironment = {
  PATH: systemPath,
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

export async function localCheckout(path: string, repository: string) {
  if ((await realpath(path).catch(() => '')) !== path)
    return fail('Open AppraiseJS on the host that has the registered checkout.')
  const git = (...args: string[]) => run('/usr/bin/git', ['--no-optional-locks', ...args], path, checkoutEnvironment)
  const root = await git('rev-parse', '--show-toplevel')
  if (root.status === 'missing') return fail('Install Git on the AppraiseJS host, then recheck.')
  if (root.status !== 'ok' || root.stdout !== path)
    return fail('Register the local Git repository root before checking GitHub.')
  const config = ['config', '--local', '--no-includes', '--name-only', '--get-regexp', '^remote\\.origin\\.url$']
  const origins = await git(...config)
  if (origins.status !== 'ok' || origins.stdout !== 'remote.origin.url')
    return fail('Set a single origin URL in this checkout before rechecking.')
  const match = await git(...config, originPattern(repository))
  if (match.status !== 'ok' || match.stdout !== 'remote.origin.url')
    return fail('The GitHub URL does not match this checkout’s origin. Enter the URL for this project.')
  const head = await git('rev-parse', '--verify', 'HEAD')
  if (head.status !== 'ok' || !sha.safeParse(head.stdout).success)
    return fail('This checkout has no committed base. Open a checkout with an existing commit and recheck.')
  return { ok: true as const, head: head.stdout }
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
        'The GitHub CLI session is signed out, expired, or revoked. Restore it on the AppraiseJS host, then recheck.',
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
    return fail('Enter a clean https://github.com/owner/repository URL, a GitHub username and, optionally, a branch.')
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath)
    return fail('This project has no registered local checkout on the AppraiseJS host.')
  const repository = githubLocation(parsed.data.repositoryUrl)
  const checkout = await localCheckout(project.canonicalPath, repository)
  if (!checkout.ok) return checkout
  const bin = host.APPRAISE_GITHUB_CLI_PATH || 'gh'
  if (bin !== 'gh' && !isAbsolute(bin)) return fail('APPRAISE_GITHUB_CLI_PATH must be an absolute executable path.')
  const env = githubCliEnvironment(host)
  // Do not run gh in a repository; its only permitted requests are fixed GET endpoints.
  const get = (endpoint: string, jq: string) =>
    run(bin, ['api', endpoint, '--hostname', 'github.com', '--method', 'GET', '--jq', jq], '/', env)
  const getAccount = () => get('user', '{id,login}')
  const actor = await getAccount()
  if (actor.status !== 'ok') return cliProblem(actor.status, 'account')
  const account = readJson(actor.stdout, accountSchema)
  if (!account) return cliProblem('failed', 'account')
  if (account.login.toLowerCase() !== parsed.data.account.toLowerCase())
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
  if (!finalCheckout.ok || finalCheckout.head !== checkout.head)
    return fail('The checkout changed during the check. Recheck before saving this setup.')
  return {
    ok: true,
    preference: {
      repository: repo.full_name,
      repositoryId: repo.id,
      account: account.login,
      accountId: account.id,
      branch,
    },
    defaultBranch: repo.default_branch,
    visibility: repo.private ? 'Private' : 'Public',
    access: repo.push === null ? 'unknown' : repo.push ? 'push-reported' : 'read-only',
    matchesCheckout: checkout.head === base.sha,
    base: base.sha,
  }
}
