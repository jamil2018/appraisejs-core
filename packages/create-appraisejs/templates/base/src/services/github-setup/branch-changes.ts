import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { z } from 'zod'

import { runGit, runGitAllowFailure } from '@/lib/repository-collaboration/git-runner'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { cliReply } from './gh-draft'
import { githubCliExecutable, localCheckout } from './github-setup'
import { readGithubSetupPreference } from './preferences'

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
type Action = 'push' | 'open-pr'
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
  const executable = await githubCliExecutable()
  if (!executable) throw new Error('Host CLI unavailable')
  const stamp = await stat(executable)
  const name = preference.repository.toLowerCase()
  const checkout = await localCheckout(path, name, preference.checkout)
  if (!checkout.ok || !checkout.branch) throw new Error('Named checkout branch needed')
  const branch = checkout.branch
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
  const current = await localCheckout(path, name, preference.checkout)
  if (!current.ok || current.head !== checkout.head || current.stamp !== checkout.stamp || current.branch !== branch)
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
    next: undefined,
    held: Boolean(next),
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
    repositoryId: remote.id,
    accountId: user.id,
    head,
    base,
    local: checkout.head,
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
    return { card: review.card, fingerprint: review.fingerprint }
  } catch {
    return unavailable
  }
}

export async function confirmBranchChange(
  _project: ActiveProjectContext,
  _expected: string,
  _decision: unknown,
  _activeProject: () => Promise<ActiveProjectContext>,
): Promise<BranchActionResult> {
  return { status: 'stale' }
}
