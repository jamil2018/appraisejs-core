import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

import { reviewedGithubCiSetupTransport } from '@/services/coordinator/github-ci-setup'
import type { CiSetupDraftReceipt, CiSetupDraftTransport } from '@/services/coordinator/ci-setup-pr'
import { ServiceError } from '@/services/shared/errors'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { githubCliEnvironment, githubSetupPreference, localCheckout } from './github-setup'
import { readGithubSetupPreference } from './preferences'

// Only the isolated browser build enables this. A real provider must first establish
// ID-scoped routing and permissions on the exact mutation paths.
const LOCAL_GH_DRAFT_RELEASED: boolean = false
const maxBytes = 2 * 1024 * 1024
const postPaths = new Set(['/git/trees', '/git/commits', '/git/refs', '/pulls'])
const getPath =
  /^(?:|\/git\/ref\/heads\/[a-z0-9_%./-]+|\/git\/commits\/[a-f0-9]{40}|\/git\/trees\/[a-f0-9]{40}\?recursive=1|\/pulls\?state=all&head=[a-z0-9-]+%3Aappraise%2Fci-[a-f0-9]{64}&per_page=100)$/i
const account = z.object({ id: z.number().int().positive(), login: z.string() })
const repository = z.object({
  id: z.number().int().positive(),
  full_name: z.string(),
  archived: z.literal(false),
  disabled: z.literal(false),
  permissions: z.object({ push: z.literal(true) }),
})
const branchRef = z.object({
  ref: z.string(),
  object: z.object({ type: z.literal('commit'), sha: z.string().regex(/^[a-f0-9]{40}$/) }),
})
const denied = () =>
  new ServiceError(
    'GitHub write access, including workflow files, could not be verified for this account and repository. Recheck GitHub setup.',
    'UNAUTHORIZED',
    403,
  )
const changed = () =>
  new ServiceError('The GitHub account, destination, or reviewed base changed. Open a fresh review.', 'CONFLICT', 409, {
    setupWriteNotDispatched: true,
  })
const unavailable = () =>
  new ServiceError('GitHub did not return a verifiable response for this operation.', 'CONFLICT', 409)

export function localGithubDraftRequested() {
  return process.env.APPRAISE_GITHUB_CLI_SETUP_WRITE_ENABLED === '1'
}

function parseResponse(raw: string) {
  const split = /\r?\n\r?\n/.exec(raw)
  if (!split) throw unavailable()
  const [line, ...headers] = raw.slice(0, split.index).split(/\r?\n/)
  const status = /^HTTP\/\d(?:\.\d)? ([1-5]\d{2})(?: |$)/.exec(line)
  if (!status) throw unavailable()
  const values = new Map<string, string>()
  for (const header of headers) {
    const pair = /^([\w-]+):\s*(.*)$/.exec(header)
    if (!pair) throw unavailable()
    const name = pair[1].toLowerCase()
    if (name === 'link' || name === 'location' || name === 'x-oauth-scopes') {
      if (values.has(name)) throw unavailable()
      values.set(name, pair[2])
    }
  }
  if (values.has('link') || (values.has('location') && Number(status[1]) !== 201)) throw unavailable()
  return {
    status: Number(status[1]),
    body: raw.slice(split.index + split[0].length),
    scopes: values.get('x-oauth-scopes'),
  }
}

export class GithubCliOfflineError extends Error {}

export async function cliReply(bin: string, endpoint: string, payload?: unknown) {
  const body = payload === undefined ? undefined : JSON.stringify(payload)
  if (body !== undefined && Buffer.byteLength(body) > maxBytes) throw unavailable()
  const args = [
    'api',
    endpoint.slice(1),
    '--hostname',
    'github.com',
    '--method',
    body === undefined ? 'GET' : 'POST',
    '--include',
    '--header',
    'Accept: application/vnd.github+json',
    '--header',
    'X-GitHub-Api-Version: 2022-11-28',
    ...(body === undefined ? [] : ['--header', 'Content-Type: application/json', '--input', '-']),
  ]
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        cwd: '/',
        env: {
          NODE_ENV: 'production',
          ...githubCliEnvironment({
            HOME: process.env.HOME,
            GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
            XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
          }),
        },
        encoding: 'utf8',
        timeout: 15_000,
        killSignal: 'SIGKILL',
        maxBuffer: maxBytes,
      },
      (error, stdout, stderr) => {
        if (!error || (error.code === 1 && stdout)) resolve(stdout)
        else if (body === undefined && error.code === 1 && /\bgh auth login\b/i.test(stderr))
          resolve('HTTP/1.1 401 GitHub CLI sign-in required\r\n\r\n{}')
        else if (
          body === undefined &&
          /no such host|network is unreachable|connection (?:refused|reset)|i\/o timeout|tls handshake timeout/i.test(
            stderr,
          )
        )
          reject(new GithubCliOfflineError('GitHub could not be reached from the host.'))
        else reject(unavailable())
      },
    )
    child.stdin?.on('error', () => {}) // The exit status and framed response decide the outcome.
    child.stdin?.end(body)
  })
  return parseResponse(output)
}

const inFlight = new Map<string, Promise<CiSetupDraftReceipt>>()

export async function configuredLocalGithubDraft(
  project: ActiveProjectContext,
  baseBranch: string,
  reviewedBase: string,
  verifyProject: () => Promise<ActiveProjectContext>,
) {
  const configured = process.env.APPRAISE_GITHUB_CLI_PATH
  if (
    !LOCAL_GH_DRAFT_RELEASED ||
    !localGithubDraftRequested() ||
    process.env.APPRAISE_GITHUB_CLI_ENABLED !== '1' ||
    !configured ||
    !isAbsolute(configured) ||
    project.kind !== 'LOCAL_WORKSPACE' ||
    !project.canonicalPath
  )
    return null
  const checkoutPath = project.canonicalPath
  const executable = await realpath(configured)
  const binary = await stat(executable)
  if (!binary.isFile() || !(binary.mode & 0o111)) return null
  const preference = githubSetupPreference.parse(await readGithubSetupPreference(project))
  if (preference.branch !== baseBranch) return null
  const repositoryName = preference.repository.toLowerCase()
  const identity = JSON.stringify([
    project.id,
    project.canonicalIdentity,
    checkoutPath,
    preference,
    executable,
    binary.dev,
    binary.ino,
    binary.mtimeMs,
    binary.size,
  ])
  const api = '/repositories/' + preference.repositoryId

  async function reply<T>(endpoint: string, schema: z.ZodType<T>, payload?: unknown, allowMissing = false) {
    const response = await cliReply(executable, endpoint, payload)
    if (response.status === 401 || response.status === 403) throw denied()
    if (allowMissing && response.status === 404) return null
    if (response.status < 200 || response.status >= 300) throw unavailable()
    try {
      return schema.parse(JSON.parse(response.body))
    } catch {
      throw unavailable()
    }
  }

  async function verifyIdentity() {
    const active = await verifyProject()
    if (
      active.id !== project.id ||
      active.canonicalIdentity !== project.canonicalIdentity ||
      active.canonicalPath !== checkoutPath
    )
      throw changed()
    const saved = await readGithubSetupPreference(active)
    const cli = await stat(executable)
    if (
      !saved ||
      JSON.stringify(saved) !== JSON.stringify(preference) ||
      (await realpath(configured!)) !== executable ||
      cli.dev !== binary.dev ||
      cli.ino !== binary.ino ||
      cli.mtimeMs !== binary.mtimeMs ||
      cli.size !== binary.size
    )
      throw changed()
    const checkout = await localCheckout(checkoutPath, repositoryName, preference.checkout)
    if (!checkout.ok || checkout.head !== reviewedBase) throw changed()
    const actor = await cliReply(executable, '/user')
    if (actor.status !== 200) throw denied()
    const scopes = new Set(actor.scopes?.split(',').map(value => value.trim()))
    if (!scopes.has('repo') || !scopes.has('workflow')) throw denied()
    const actual = account.safeParse(JSON.parse(actor.body))
    if (
      !actual.success ||
      actual.data.id !== preference.accountId ||
      actual.data.login.toLowerCase() !== preference.account.toLowerCase()
    )
      throw changed()
    const remote = await reply(api, repository)
    if (remote?.id !== preference.repositoryId || remote.full_name.toLowerCase() !== repositoryName) throw changed()
  }

  async function beforeWrite() {
    const base = await reply(
      api + '/git/ref/heads/' + baseBranch.split('/').map(encodeURIComponent).join('/'),
      branchRef,
    )
    if (base?.ref !== 'refs/heads/' + baseBranch || base.object.sha !== reviewedBase) throw changed()
    await verifyIdentity()
  }

  await verifyIdentity()
  const destination = {
    projectId: project.id,
    repository: repositoryName,
    repositoryId: preference.repositoryId,
    baseBranch,
  }
  const getTransport = (recheck: () => Promise<void>) =>
    reviewedGithubCiSetupTransport(destination, async (path, schema, body, allowMissing) => {
      if (body !== undefined) {
        if (!postPaths.has(path)) throw unavailable()
        await recheck()
        await beforeWrite()
      } else if (!getPath.test(path)) throw unavailable()
      return reply(api + path, schema, body, allowMissing)
    })
  const transport: CiSetupDraftTransport = {
    async createDraft(intent, recheck) {
      if (intent.checkoutPath !== checkoutPath || intent.baseCommit !== reviewedBase) throw changed()
      const operation = identity + ':' + intent.operationId
      const existing = inFlight.get(operation)
      if (existing) {
        await recheck()
        await verifyIdentity()
        return existing
      }
      const task = getTransport(recheck).createDraft(intent, async () => {
        await recheck()
        await verifyIdentity()
      })
      inFlight.set(operation, task)
      try {
        return await task
      } finally {
        if (inFlight.get(operation) === task) inFlight.delete(operation)
      }
    },
  }
  return { destination, identity, transport }
}
