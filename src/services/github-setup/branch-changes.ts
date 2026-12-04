import { createHash } from 'node:crypto'
import { lstat, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'

import { runGit, runGitAllowFailure } from '@/lib/repository-collaboration/git-runner'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { cliReply } from './gh-draft'
import { localCheckout, validBranch } from './github-setup'
import { privateGithubDirectory, readGithubSetupPreference } from './preferences'

// The fixture endpoint has no GitHub equivalent. The build used by customers
// never enables either command, including when the host opts in to read checks.
const BRANCH_WRITES_REHEARSED: boolean = false
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const actor = z.object({ id, login: z.string() })
const repo = z.object({
  id,
  full_name: z.string(),
  default_branch: z.string(),
  archived: z.boolean(),
  disabled: z.boolean(),
  permissions: z.object({ push: z.boolean() }).optional(),
})
const ref = z.object({ name: z.string(), protected: z.boolean(), commit: z.object({ sha }) })
const side = z.object({ ref: z.string(), sha, repo: z.object({ id }) })
const prs = z
  .array(z.object({ number: id, state: z.literal('open'), head: side, base: side, body: z.string().nullable() }))
  .max(1)
const confirmation = z.enum(['push', 'open-pr'])
type Action = z.infer<typeof confirmation>
type Relation = 'equal' | 'ahead' | 'behind' | 'diverged' | 'unknown'

export type BranchCard = {
  state: 'unconnected' | 'unavailable' | Relation | 'unpublished'
  branch?: string
  repository?: string
  base?: string
  dirty?: boolean
  pull?: number
  next?: Action
  held?: boolean
  claimed?: boolean
  blocked?: 'base-branch' | 'protected' | 'base-history'
}

export type BranchActionResult = {
  status: 'pushed' | 'opened' | 'stale' | 'unknown'
  branch?: string
  pull?: number
  repository?: string
}

type Review = { card: BranchCard; fingerprint: string }
const unavailable: Review = { card: { state: 'unavailable' }, fingerprint: '' }
const sectionMissing: Review = { card: { state: 'unconnected' }, fingerprint: '' }

function assertReply<T>(reply: Awaited<ReturnType<typeof cliReply>>, schema: z.ZodType<T>) {
  if (reply.status !== 200) throw new Error('GitHub read unavailable')
  return schema.parse(JSON.parse(reply.body))
}

export async function classifyGitTips(path: string, local: string, remote: string): Promise<Relation> {
  if (!sha.safeParse(local).success || !sha.safeParse(remote).success) return 'unknown'
  if (local === remote) return 'equal'
  const ancestor = (older: string, newer: string) =>
    runGitAllowFailure(path, { kind: 'ci-review-ancestor', older, newer })
  const [forward, backward] = await Promise.all([ancestor(remote, local), ancestor(local, remote)])
  if (forward.exitCode > 1 || backward.exitCode > 1) return 'unknown'
  return forward.exitCode === 0 ? 'ahead' : backward.exitCode === 0 ? 'behind' : 'diverged'
}

async function inspect(project: ActiveProjectContext, verifyClean?: (path: string, head: string) => Promise<unknown>) {
  const path = project.kind === 'LOCAL_WORKSPACE' ? project.canonicalPath : null
  if (!path) return null
  const preference = await readGithubSetupPreference(project)
  if (!preference) return null
  if (process.env.APPRAISE_GITHUB_CLI_ENABLED !== '1') throw new Error('Host CLI disabled')
  const binary =
    process.env.APPRAISE_GITHUB_CLI_PATH ??
    (
      await Promise.all(
        ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].map(candidate =>
          realpath(candidate).then(
            () => candidate,
            () => '',
          ),
        ),
      )
    ).find(Boolean)
  if (!binary) throw new Error('Host CLI unavailable')
  if (!isAbsolute(binary)) throw new Error('Host CLI path')
  const executable = await realpath(binary)
  const stamp = await stat(executable)
  if (!stamp.isFile() || !(stamp.mode & 0o111)) throw new Error('Host CLI unavailable')
  const name = preference.repository.toLowerCase()
  const checkout = await localCheckout(path, name)
  if (!checkout.ok) throw new Error('Checkout unavailable')
  // The callback never receives arbitrary Git args or writes to a ref.
  const readBranch = async () => {
    const line = (await runGit(path, { kind: 'ci-review-branch' })).stdout.trim()
    const branch = line.slice('refs/heads/'.length)
    if (!line.startsWith('refs/heads/') || !validBranch(branch)) throw new Error('Named branch needed')
    return branch
  }
  const branch = await readBranch()
  if (verifyClean) await verifyClean(path, checkout.head)
  const dirty = verifyClean ? false : Boolean((await runGit(path, { kind: 'ci-review-worktree-status' })).stdout)
  const api = '/repos/' + name
  const identity = await cliReply(executable, '/user')
  const user = assertReply(identity, actor)
  if (user.id !== preference.accountId || user.login.toLowerCase() !== preference.account.toLowerCase())
    throw new Error('Account changed')
  const remote = assertReply(await cliReply(executable, api), repo)
  if (
    remote.id !== preference.repositoryId ||
    remote.full_name.toLowerCase() !== name ||
    remote.archived ||
    remote.disabled
  )
    throw new Error('Repository changed')
  const readRef = async (key: string, missing = false) => {
    const reply = await cliReply(executable, api + '/branches/' + encodeURIComponent(key))
    if (missing && reply.status === 404) return null
    const current = assertReply(reply, ref)
    if (current.name !== key) throw new Error('Unexpected remote branch')
    return current
  }
  const [base, head] = await Promise.all([readRef(preference.branch), readRef(branch, true)])
  if (!base) throw new Error('Base unavailable')
  const findPull = async (headRef: typeof head, baseRef: typeof base) => {
    const owner = name.split('/')[0]
    const query = new URLSearchParams({
      state: 'open',
      head: owner + ':' + branch,
      base: preference.branch,
      per_page: '100',
    })
    const [candidate] = assertReply(await cliReply(executable, api + '/pulls?' + query), prs)
    if (!candidate) return undefined
    if (
      !headRef ||
      candidate.head.repo.id !== remote.id ||
      candidate.base.repo.id !== remote.id ||
      candidate.head.ref !== branch ||
      candidate.base.ref !== preference.branch ||
      candidate.head.sha !== headRef.commit.sha ||
      candidate.base.sha !== baseRef.commit.sha
    )
      throw new Error('Pull request identity changed')
    return candidate
  }
  const pull = branch === preference.branch ? undefined : (await findPull(head, base))?.number
  const current = await localCheckout(path, name)
  if (!current.ok || current.head !== checkout.head || (await readBranch()) !== branch)
    throw new Error('Checkout changed')
  const state = head ? await classifyGitTips(path, checkout.head, head.commit.sha) : 'unpublished'
  const baseRelation = await classifyGitTips(path, checkout.head, base.commit.sha)
  const eligible = !dirty && branch !== preference.branch && branch !== remote.default_branch && !head?.protected
  const next: Action | undefined =
    eligible && baseRelation === 'ahead'
      ? state === 'ahead' || state === 'unpublished'
        ? 'push'
        : state === 'equal' && !pull
          ? 'open-pr'
          : undefined
      : undefined
  const scopes = identity.scopes?.split(',').map(value => value.trim()) ?? []
  const writes =
    BRANCH_WRITES_REHEARSED &&
    process.env.APPRAISE_BRANCH_FIXTURE_WRITES === '1' &&
    Boolean(process.env.APPRAISE_GITHUB_CLI_PATH) &&
    scopes.includes('repo') &&
    remote.permissions?.push === true
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        project: [project.id, project.canonicalIdentity, path],
        tool: [executable, stamp.dev, stamp.ino, stamp.mtimeMs, stamp.size],
        preference,
        branch,
        local: checkout.head,
        remote: head?.commit.sha ?? null,
        base: base.commit.sha,
        dirty,
        pull,
        next,
      }),
    )
    .digest('hex')
  const card: BranchCard = {
    state,
    branch,
    repository: name,
    base: preference.branch,
    dirty,
    pull,
    next: writes ? next : undefined,
    held: Boolean(next && !writes),
    blocked:
      branch === preference.branch || branch === remote.default_branch
        ? 'base-branch'
        : head?.protected
          ? 'protected'
          : (state === 'ahead' || state === 'unpublished' || (state === 'equal' && !pull)) && baseRelation !== 'ahead'
            ? 'base-history'
            : undefined,
  }
  return {
    card,
    fingerprint,
    executable,
    repositoryId: remote.id,
    accountId: user.id,
    head,
    base,
    local: checkout.head,
    findPull,
    readRef,
  }
}

export async function observeLandPull(
  project: ActiveProjectContext,
  verifyClean: (path: string, head: string) => Promise<unknown>,
) {
  const reading = await inspect(project, verifyClean)
  if (!reading?.head || !reading.card.pull || reading.local !== reading.head.commit.sha) return null
  const { accountId, repositoryId, head, base, card, fingerprint } = reading
  const pull = card.pull
  if (!pull) return null
  return {
    accountId,
    repositoryId,
    branchReview: fingerprint,
    repo: card.repository!,
    pull,
    head: head.commit.sha,
    base: base.commit.sha,
    headRef: head.name,
    baseRef: base.name,
  }
}

export async function reviewBranchChanges(
  project: ActiveProjectContext,
  verifyClean?: (path: string, head: string) => Promise<unknown>,
): Promise<Review> {
  try {
    const review = await inspect(project, verifyClean)
    if (!review) return sectionMissing
    if (review.card.next) {
      const claimed = await (async () => {
        try {
          const directory = await privateGithubDirectory('github-branch-receipts', false)
          await lstat(join(directory, review.fingerprint + '-' + review.card.next))
          return true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
          throw error
        }
      })()
      if (claimed) review.card = { ...review.card, next: undefined, claimed: true }
    }
    return { card: review.card, fingerprint: review.fingerprint }
  } catch {
    return unavailable
  }
}

export async function confirmBranchChange(
  project: ActiveProjectContext,
  expected: string,
  decision: unknown,
  activeProject: () => Promise<ActiveProjectContext>,
): Promise<BranchActionResult> {
  if (!BRANCH_WRITES_REHEARSED || process.env.APPRAISE_BRANCH_FIXTURE_WRITES !== '1') return { status: 'stale' }
  const action = confirmation.safeParse(decision)
  if (!action.success || !/^[a-f0-9]{64}$/.test(expected)) return { status: 'stale' }
  async function inspectActive() {
    const active = await activeProject()
    if (
      active.id !== project.id ||
      active.canonicalIdentity !== project.canonicalIdentity ||
      active.canonicalPath !== project.canonicalPath
    )
      return null
    return inspect(active)
  }
  const before = await inspectActive().catch(() => null)
  if (!before || before.fingerprint !== expected || before.card.next !== action.data) return { status: 'stale' }
  const directory = await privateGithubDirectory('github-branch-receipts', true)
  const claim = join(directory, expected + '-' + action.data)
  try {
    // A claim is terminal for dispatch, including across process restart and lost acknowledgements.
    await writeFile(claim, 'reserved\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { status: 'unknown' }
    throw error
  }
  const reviewed = await inspectActive().catch(() => null)
  if (!reviewed || reviewed.fingerprint !== expected || reviewed.card.next !== action.data) return { status: 'stale' }
  const { card, executable, local, head, base, readRef, findPull } = reviewed
  const branch = card.branch!
  const baseName = card.base!
  const isPush = action.data === 'push'
  const endpoint = '/appraise-fixture/repositories/' + reviewed.repositoryId + '/' + action.data
  // This endpoint is implemented solely by the disposable executable; GitHub has no corresponding write route.
  await cliReply(executable, endpoint, {
    branch,
    base: baseName,
    expectedBase: base.commit.sha,
    expectedHead: head?.commit.sha ?? null,
    local,
    operation: expected,
  }).catch(() => undefined)
  // Reconcile once regardless of the acknowledgement; a mismatched or missing read never authorizes redispatch.
  const receipt = await (async (): Promise<BranchActionResult> => {
    const [actualHead, actualBase] = await Promise.all([readRef(branch), readRef(baseName)])
    if (actualBase?.commit.sha !== base.commit.sha || actualHead?.commit.sha !== local) return { status: 'unknown' }
    if (isPush) return { status: 'pushed', branch }
    const pull = await findPull(actualHead, actualBase)
    return pull?.body === '<!-- appraise-branch:' + expected + ' -->'
      ? { status: 'opened', pull: pull.number, repository: card.repository }
      : { status: 'unknown' }
  })().catch((): BranchActionResult => ({ status: 'unknown' }))
  // The result is a separate receipt. The exclusive claim remains authoritative for dispatch.
  if ((await lstat(claim)).isFile())
    await writeFile(claim + '.result', JSON.stringify(receipt), { mode: 0o600, flag: 'wx' })
  return receipt
}
