import { createHash } from 'node:crypto'
import { open, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { deriveCoordinatorProjectIdentity } from '@/lib/coordinator-api/project-identity'
import { matchesRegistrationMarker, readRegistrationMarker } from '@/lib/target-project-marker'
import { runGit, runGitAllowFailure } from '@/lib/repository-collaboration/git-runner'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { cliReply } from './gh-draft'
import { githubCliExecutable, localCheckout } from './github-setup'
import { privateGithubDirectory, readGithubSetupPreference } from './preferences'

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
const openPull = z.object({ number: id, state: z.literal('open'), head: side, base: side, body: z.string().nullable() })
const prs = z.array(openPull).max(1)
const createdPull = z.object({
  number: id,
  state: z.literal('open'),
  draft: z.literal(true),
  head: side,
  base: side,
})
type Action = 'push' | 'open-pr'
type Relation = 'equal' | 'ahead' | 'behind' | 'diverged' | 'unknown'

export type BranchCard = {
  state: 'unconnected' | 'unavailable' | Relation | 'unpublished'
  branch?: string
  repository?: string
  base?: string
  tips?: { local: string; remote?: string; base: string }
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

async function checkoutChanges(project: ActiveProjectContext, path: string) {
  const { stdout } = await runGit(path, { kind: 'ci-review-worktree-status' })
  // Git normally collapses the untracked directory. Never filter a tracked or staged change.
  if (stdout && stdout !== '?? .appraisejs/\0' && stdout !== '?? .appraisejs/project.json\0') return { dirty: true }
  const marker = await readRegistrationMarker(path)
  if (!marker) return { dirty: marker === null || Boolean(stdout) }
  const registered = await prisma.targetProject.findFirst({
    where: {
      id: project.id,
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: path,
      canonicalIdentity: project.canonicalIdentity,
    },
    select: { id: true, fingerprint: true, displayName: true, automationFramework: true },
  })
  const hub = await deriveCoordinatorProjectIdentity(process.cwd())
  if (!registered || !matchesRegistrationMarker(marker.text, registered, hub.projectFingerprint)) return { dirty: true }
  return { dirty: false, markerDigest: marker.digest }
}

function matchesPullTips(
  pull: z.infer<typeof openPull>,
  repositoryId: number,
  branch: string,
  head: string,
  baseBranch: string,
) {
  return (
    pull.head.repo.id === repositoryId &&
    pull.base.repo.id === repositoryId &&
    pull.head.ref === branch &&
    pull.base.ref === baseBranch &&
    pull.head.sha === head
  )
}

async function inspect(project: ActiveProjectContext) {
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
  const { dirty, markerDigest } = await checkoutChanges(project, path)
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
  const confirmConflict = async (candidate: z.infer<typeof openPull>, baseRef: typeof base) => {
    // A conflicting PR can report the previous base even after the branch advances.
    // Accept it for local review only when the exact PR confirms the conflict and
    // the recorded base is in both histories. Never enable a branch write here.
    if (dirty || checkout.head !== candidate.head.sha) throw new Error('Pull request changed')
    const detail = assertReply(
      await cliReply(executable, api + '/pulls/' + candidate.number),
      openPull.extend({ mergeable: z.literal(false) }),
    )
    if (
      detail.number !== candidate.number ||
      !matchesPullTips(detail, remote.id, branch, candidate.head.sha, preference.branch) ||
      detail.base.sha !== candidate.base.sha ||
      (await classifyGitTips(path, baseRef.commit.sha, candidate.base.sha)) !== 'ahead' ||
      (await classifyGitTips(path, candidate.head.sha, candidate.base.sha)) !== 'ahead'
    )
      throw new Error('Conflicting pull request could not be verified')
  }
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
    if (!headRef || !matchesPullTips(candidate, remote.id, branch, headRef.commit.sha, preference.branch))
      throw new Error('Pull request identity changed')
    if (candidate.base.sha !== baseRef.commit.sha) await confirmConflict(candidate, baseRef)
    return candidate
  }
  const candidate = branch === preference.branch ? undefined : await findPull(head, base)
  const pull = candidate?.number
  const priorBase = candidate && candidate.base.sha !== base.commit.sha ? candidate.base.sha : undefined
  const current = await localCheckout(path, name, preference.checkout)
  if (!current.ok || current.head !== checkout.head || current.stamp !== checkout.stamp || current.branch !== branch)
    throw new Error('Checkout changed')
  const state = head ? await classifyGitTips(path, checkout.head, head.commit.sha) : 'unpublished'
  const baseRelation = await classifyGitTips(path, checkout.head, base.commit.sha)
  const eligible =
    !dirty &&
    remote.permissions?.push === true &&
    branch !== preference.branch &&
    branch !== remote.default_branch &&
    !head?.protected
  const next: Action | undefined =
    eligible && !priorBase && baseRelation === 'ahead'
      ? state === 'ahead' || state === 'unpublished'
        ? 'push'
        : state === 'equal' && !pull
          ? 'open-pr'
          : undefined
      : undefined
  const writeEnabled = process.env.APPRAISE_GITHUB_BRANCH_WRITE_ENABLED === '1'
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
        markerDigest,
        priorBase,
        pull,
        next,
        writeEnabled,
      }),
    )
    .digest('hex')
  const card: BranchCard = {
    state,
    branch,
    repository: name,
    base: preference.branch,
    tips: { local: checkout.head, remote: head?.commit.sha, base: base.commit.sha },
    dirty,
    pull,
    next: writeEnabled ? next : undefined,
    held: Boolean(next) && !writeEnabled,
    blocked:
      branch === preference.branch || branch === remote.default_branch
        ? 'base-branch'
        : head?.protected
          ? 'protected'
          : (state === 'ahead' || state === 'unpublished' || (state === 'equal' && !pull)) && baseRelation !== 'ahead'
            ? 'base-history'
            : undefined,
  }
  if (card.next) card.claimed = await branchClaimed(project, fingerprint)
  if (card.claimed) card.next = undefined
  return {
    card,
    fingerprint,
    markerDigest,
    repositoryId: remote.id,
    accountId: user.id,
    executable,
    head,
    base,
    local: checkout.head,
  }
}

export async function observeLandPull(project: ActiveProjectContext) {
  const reading = await inspect(project)
  if (!reading?.head || reading.card.dirty || !reading.card.pull || reading.local !== reading.head.commit.sha)
    return null
  const { accountId, repositoryId, head, base, card, fingerprint } = reading
  const pull = card.pull
  if (!pull) return null
  return {
    accountId,
    repositoryId,
    branchReview: fingerprint,
    ...(reading.markerDigest ? { markerDigest: reading.markerDigest } : {}),
    repo: card.repository!,
    pull,
    head: head.commit.sha,
    base: base.commit.sha,
    headRef: head.name,
    baseRef: base.name,
  }
}

export async function reviewBranchChanges(project: ActiveProjectContext): Promise<Review> {
  try {
    const review = await inspect(project)
    if (!review) return sectionMissing
    return { card: review.card, fingerprint: review.fingerprint }
  } catch {
    return unavailable
  }
}

function claimName(project: ActiveProjectContext, fingerprint: string) {
  return createHash('sha256')
    .update(JSON.stringify([project.id, project.canonicalIdentity, fingerprint]))
    .digest('hex')
}

async function branchClaimed(project: ActiveProjectContext, fingerprint: string) {
  try {
    const directory = await privateGithubDirectory('github-branch-receipts', false)
    const receipt = await stat(join(directory, claimName(project, fingerprint)))
    return receipt.isFile() && (receipt.mode & 0o077) === 0
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function claimBranch(project: ActiveProjectContext, fingerprint: string) {
  const directory = await privateGithubDirectory('github-branch-receipts', true)
  try {
    const receipt = await open(join(directory, claimName(project, fingerprint)), 'wx', 0o600)
    try {
      await receipt.sync()
    } finally {
      await receipt.close()
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

async function releaseBranchClaim(project: ActiveProjectContext, fingerprint: string) {
  const directory = await privateGithubDirectory('github-branch-receipts', false)
  await unlink(join(directory, claimName(project, fingerprint)))
}

async function intendedPushOrigin(path: string, repository: string) {
  const { stdout } = await runGit(path, { kind: 'remote-push-urls', remote: 'origin' })
  const urls = stdout.trim().split(/\r?\n/)
  if (urls.length !== 1) return false
  const canonical = urls[0]
    .replace(/\.git\/?$/i, '')
    .replace(/\/$/, '')
    .toLowerCase()
  return [
    'https://github.com/' + repository,
    'git@github.com:' + repository,
    'ssh://git@github.com/' + repository,
  ].includes(canonical)
}

function sameProject(left: ActiveProjectContext, right: ActiveProjectContext) {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.canonicalIdentity === right.canonicalIdentity &&
    left.canonicalPath === right.canonicalPath
  )
}

type InspectedBranch = NonNullable<Awaited<ReturnType<typeof inspect>>>

async function requestedReview(
  project: ActiveProjectContext,
  expected: string,
  decision: Action,
  activeProject: () => Promise<ActiveProjectContext>,
) {
  if (!sameProject(project, await activeProject())) return null
  const review = await inspect(project)
  return review?.fingerprint === expected && review.card.next === decision ? review : null
}

async function claimedReview(
  project: ActiveProjectContext,
  expected: string,
  activeProject: () => Promise<ActiveProjectContext>,
) {
  if (!sameProject(project, await activeProject())) return null
  const review = await inspect(project)
  if (!review || review.fingerprint !== expected || !review.card.claimed || review.card.next) return null
  return sameProject(project, await activeProject()) ? review : null
}

async function pushReviewedBranch(project: ActiveProjectContext, review: InspectedBranch): Promise<BranchActionResult> {
  const path = project.canonicalPath!
  const branch = review.card.branch!
  const repository = review.card.repository!
  try {
    await runGit(path, { kind: 'push-commit', remote: 'origin', branch, commit: review.local })
  } catch {
    // The command can report failure after the remote accepted the push; read its tip either way.
  }
  const result = await inspect(project)
  return result?.head?.commit.sha === review.local ? { status: 'pushed', branch, repository } : { status: 'unknown' }
}

function matchesCreatedPull(pull: z.infer<typeof createdPull>, review: InspectedBranch) {
  return (
    pull.head.ref === review.card.branch &&
    pull.head.sha === review.local &&
    pull.head.repo.id === review.repositoryId &&
    pull.base.ref === review.card.base &&
    pull.base.sha === review.base.commit.sha &&
    pull.base.repo.id === review.repositoryId
  )
}

async function openReviewedPull(project: ActiveProjectContext, review: InspectedBranch): Promise<BranchActionResult> {
  const branch = review.card.branch!
  const repository = review.card.repository!
  const response = await cliReply(review.executable, '/repos/' + repository + '/pulls', {
    title: 'Review ' + branch,
    head: branch,
    base: review.card.base,
    body: 'Draft pull request opened from the reviewed AppraiseJS branch.',
    draft: true,
  })
  if (response.status !== 201) return { status: 'unknown' }
  const pull = createdPull.parse(JSON.parse(response.body))
  if (!matchesCreatedPull(pull, review)) return { status: 'unknown' }
  const result = await inspect(project)
  return result?.card.pull === pull.number
    ? { status: 'opened', branch, repository, pull: pull.number }
    : { status: 'unknown' }
}

export async function confirmBranchChange(
  project: ActiveProjectContext,
  expected: string,
  decision: unknown,
  activeProject: () => Promise<ActiveProjectContext>,
): Promise<BranchActionResult> {
  if (!/^[a-f0-9]{64}$/.test(expected) || (decision !== 'push' && decision !== 'open-pr')) return { status: 'stale' }
  let claimed = false
  let dispatched = false
  try {
    const reviewed = await requestedReview(project, expected, decision, activeProject)
    if (!reviewed || !(await claimBranch(project, expected))) return { status: 'stale' }
    claimed = true
    const current = await claimedReview(project, expected, activeProject)
    if (!current) return { status: 'stale' }
    if (decision === 'push' && !(await intendedPushOrigin(project.canonicalPath!, reviewed.card.repository!)))
      return { status: 'stale' }
    dispatched = true
    return decision === 'push' ? await pushReviewedBranch(project, reviewed) : await openReviewedPull(project, current)
  } catch {
    return { status: 'unknown' }
  } finally {
    if (claimed && !dispatched) {
      // No Git or GitHub write was attempted; a fresh confirmation can safely retry this review.
      await releaseBranchClaim(project, expected).catch(() => {})
    }
  }
}
