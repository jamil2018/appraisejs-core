import { createHash } from 'node:crypto'
import { z } from 'zod'

import {
  reviewablePath,
  reviewableText,
  type ReviewFile,
  type ReviewSnapshot,
} from '@/lib/repository-collaboration/review-text'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readPullScenarios } from './pull-scenario-review'
import { cliReply } from './gh-draft'
import { githubCliExecutable, localCheckout, validBranch, type GithubSetupPreference } from './github-setup'
import { readGithubSetupPreference } from './preferences'

const id = z.number().int().positive().safe()
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const person = z.object({ login: z.string().max(100) }).nullable()
const ref = z.object({ ref: z.string().refine(validBranch), sha, repo: z.object({ id }) })
const pull = z.object({
  id,
  number: id,
  base: ref,
  head: ref,
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  draft: z.boolean(),
  changed_files: z.number().int().nonnegative(),
})
const files = z
  .array(
    z.object({
      filename: z.string(),
      status: z.string().max(20),
      patch: z.string().optional(),
    }),
  )
  .max(50)
const note = z.object({ id, user: person, body: z.string() })
const issueNotes = z.array(note).max(50)
const reviewNotes = z
  .array(
    note.extend({
      path: z.string(),
      line: id.nullable().optional(),
      side: z.enum(['LEFT', 'RIGHT']).optional(),
      commit_id: sha,
    }),
  )
  .max(50)
const checks = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z
    .array(
      z.object({
        id,
        name: z.string(),
        status: z.string().max(40),
        conclusion: z.string().max(40).nullable(),
        head_sha: sha,
      }),
    )
    .max(50),
})

const safe = (text: string, max: number) => (reviewableText(text, max) ? text : 'Preview unavailable.')
const readNumber = (selection: unknown) =>
  typeof selection === 'string' && /^[1-9]\d{0,9}$/.test(selection) ? Number(selection) : null

type Pull = z.infer<typeof pull>
type Selection = { number: unknown; scope: unknown }
type DisplayedBase = Pick<GithubSetupPreference, 'repository' | 'branch'>
type Problem = 'unavailable' | 'unconnected' | 'stale' | 'recheck' | 'out-of-scope'

const sameReading = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
const problem = (state: Problem) => ({ state })
const repositoryKey = (saved: DisplayedBase) => [saved.repository.toLowerCase(), saved.branch]

function pullReviewScope(project: ActiveProjectContext, saved: GithubSetupPreference) {
  if (!saved.checkout || project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) return null
  return createHash('sha256')
    .update(JSON.stringify([project.id, project.canonicalIdentity, saved]))
    .digest('hex')
}

export async function readPullReviewScope(project: ActiveProjectContext, displayed?: DisplayedBase) {
  const saved = await readGithubSetupPreference(project).catch(() => null)
  if (!saved) return null
  if (displayed && !sameReading(repositoryKey(displayed), repositoryKey(saved))) return null
  return pullReviewScope(project, saved)
}

function githubReader(executable: string) {
  return async function read<T>(url: string, schema: z.ZodType<T>) {
    const reply = await cliReply(executable, url)
    if (reply.status !== 200) throw new Error('GitHub read unavailable')
    return schema.parse(JSON.parse(reply.body))
  }
}

async function openCheckout(path: string, saved: GithubSetupPreference) {
  if (process.env.APPRAISE_GITHUB_CLI_ENABLED !== '1') return problem('unavailable')
  const repository = saved.repository.toLowerCase()
  const checkout = await localCheckout(path, repository, saved.checkout)
  if (!checkout.ok) return problem('recheck')
  const executable = await githubCliExecutable()
  if (!executable) return problem('recheck')
  return { repository, stamp: checkout.stamp, read: githubReader(executable) }
}

function matchesPullScope(project: ActiveProjectContext, saved: GithubSetupPreference, scope: unknown) {
  return typeof scope === 'string' && scope === pullReviewScope(project, saved)
}

async function connect(project: ActiveProjectContext, path: string, selection: Selection) {
  const saved = await readGithubSetupPreference(project)
  if (!saved) return problem('unconnected')
  if (!matchesPullScope(project, saved, selection.scope)) return problem('stale')
  const checkout = await openCheckout(path, saved)
  if ('state' in checkout) return checkout
  return { saved, checkout }
}

type Reader = ReturnType<typeof githubReader>

async function verifyConnection(read: Reader, saved: GithubSetupPreference, repo: string) {
  const account = await read('/user', z.object({ id, login: z.string() }))
  if (!sameReading([account.id, account.login.toLowerCase()], [saved.accountId, saved.account.toLowerCase()]))
    throw new Error('GitHub account changed')
  const remote = await read(repo, z.object({ id, full_name: z.string(), disabled: z.boolean() }))
  if (
    !sameReading(
      [remote.id, remote.full_name.toLowerCase(), remote.disabled],
      [saved.repositoryId, saved.repository.toLowerCase(), false],
    )
  )
    throw new Error('GitHub repository changed')
}

function matchesPull(item: Pull, number: number, saved: GithubSetupPreference) {
  return sameReading(
    [item.state, item.number, item.base.repo.id, item.head.repo.id, item.base.ref],
    ['open', number, saved.repositoryId, saved.repositoryId, saved.branch],
  )
}

async function readPullDetails(read: Reader, repo: string, first: Pull) {
  const pr = repo + '/pulls/' + first.number
  const [fileRows, issueRows, reviewRows, checkRows] = await Promise.all([
    first.changed_files <= 50 ? read(pr + '/files?per_page=50', files).catch(() => null) : null,
    read(repo + '/issues/' + first.number + '/comments?per_page=50', issueNotes).catch(() => null),
    read(pr + '/comments?per_page=50', reviewNotes).catch(() => null),
    read(repo + '/commits/' + first.head.sha + '/check-runs?per_page=50', checks).catch(() => null),
  ])
  return { fileRows, issueRows, reviewRows, checkRows }
}

type Details = Awaited<ReturnType<typeof readPullDetails>>

function textualPatch(patch: string, remaining: number) {
  const bytes = Buffer.byteLength(patch)
  if (bytes > remaining || !reviewableText(patch, 16_000) || !/^@@ -\d/.test(patch)) return []
  return patch.split(/\n(?=@@ -\d)/)
}

function reviewFiles(rows: Details['fileRows'], count: number) {
  if (rows?.length !== count || new Set(rows.map(row => row.filename)).size !== count)
    return { projected: [], verified: false }
  let remaining = 160_000
  const projected = rows
    .filter(row => reviewablePath(row.filename))
    .map(row => {
      const patch = row.patch ?? ''
      const hunks = textualPatch(patch, remaining)
      if (hunks.length) remaining -= Buffer.byteLength(patch)
      return { path: row.filename, state: row.status, hunks }
    })
  return { projected, verified: true }
}

function revisionNotes(rows: Details, head: string) {
  const issue = (rows.issueRows ?? []).map(row => ({
    key: 'issue-' + row.id,
    login: safe(row.user?.login ?? 'Deleted account', 100),
    body: safe(row.body, 4000),
    anchor: '',
  }))
  const inline = (rows.reviewRows ?? [])
    .filter(row => reviewablePath(row.path))
    .map(row => ({
      key: 'review-' + row.id,
      login: safe(row.user?.login ?? 'Deleted account', 100),
      body: safe(row.body, 4000),
      anchor: row.path + ' · ' + commentLocation(row, head),
    }))
  return [...issue, ...inline]
}

function commentLocation(row: z.infer<typeof reviewNotes>[number], head: string) {
  if (row.commit_id !== head || !row.line || !row.side) return 'earlier revision or file comment'
  const side = { LEFT: 'old line ', RIGHT: 'new line ' }
  return side[row.side] + row.line
}

function checksForHead(rows: Details['checkRows'], head: string) {
  if (!rows || rows.total_count !== rows.check_runs.length || rows.check_runs.some(check => check.head_sha !== head))
    return null
  return rows.check_runs.map(check => ({
    id: check.id,
    name: safe(check.name, 250),
    status: safe((check.status === 'completed' ? check.conclusion : check.status) ?? 'No conclusion', 40),
  }))
}

function reviewSnapshot(
  project: ActiveProjectContext,
  stamp: string,
  saved: GithubSetupPreference,
  first: Pull,
  projected: ReviewFile[],
): ReviewSnapshot {
  return {
    base: first.base.ref + ' · ' + first.base.sha,
    branch: first.head.ref,
    head: first.head.sha,
    files: projected,
    omitted: first.changed_files - projected.length,
    revision: createHash('sha256')
      .update(
        JSON.stringify([
          project.id,
          project.canonicalIdentity,
          stamp,
          saved,
          first.id,
          first.base,
          first.head,
          projected,
        ]),
      )
      .digest('hex'),
  }
}

async function latestIdentity(
  read: Reader,
  repo: string,
  project: ActiveProjectContext,
  path: string,
  saved: GithubSetupPreference,
  first: Pull,
) {
  const [last, checkout, current] = await Promise.all([
    read(repo + '/pulls/' + first.number, pull),
    localCheckout(path, saved.repository.toLowerCase(), saved.checkout),
    readGithubSetupPreference(project),
  ])
  await verifyConnection(read, saved, repo)
  return checkout.ok ? [last, checkout.stamp, current] : null
}

function observedPull(
  project: ActiveProjectContext,
  stamp: string,
  saved: GithubSetupPreference,
  first: Pull,
  details: Details,
) {
  const { projected, verified } = reviewFiles(details.fileRows, first.changed_files)
  return {
    state: 'observed' as const,
    snapshot: reviewSnapshot(project, stamp, saved, first, projected),
    number: first.number,
    repository: saved.repository.toLowerCase(),
    fileListVerified: verified,
    title: safe(first.title, 300),
    summary: safe(first.body ?? '', 8000),
    pullState: first.draft ? 'Draft' : safe(first.state, 40),
    notes: revisionNotes(details, first.head.sha),
    notesComplete: Boolean(details.issueRows && details.reviewRows),
    checks: checksForHead(details.checkRows, first.head.sha),
  }
}

async function readConnectedPull(
  project: ActiveProjectContext,
  path: string,
  number: number,
  saved: GithubSetupPreference,
  checkout: Exclude<Awaited<ReturnType<typeof openCheckout>>, { state: Problem }>,
) {
  const { repository, stamp, read } = checkout
  const repo = '/repos/' + repository
  await verifyConnection(read, saved, repo)
  const first = await read(repo + '/pulls/' + number, pull)
  if (!matchesPull(first, number, saved)) return problem('out-of-scope')
  const details = await readPullDetails(read, repo, first)
  const status = observedPull(project, stamp, saved, first, details)
  const scenarios = status.fileListVerified
    ? await readPullScenarios(project.id, read, repo, first.base.sha, status.snapshot).catch(() => null)
    : null
  const latest = await latestIdentity(read, repo, project, path, saved, first)
  if (!sameReading(latest, [first, stamp, saved])) return problem('stale')
  return { ...status, scenarios }
}

function pullLocation(project: ActiveProjectContext, selection: Selection) {
  const number = readNumber(selection.number)
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath || !number) return null
  return { path: project.canonicalPath, number }
}

export async function readPullCodeReview(project: ActiveProjectContext, selection: Selection) {
  const location = pullLocation(project, selection)
  if (!location) return problem('unavailable')
  const { path, number } = location
  const connected = await connect(project, path, selection).catch(() => problem('unavailable'))
  if ('state' in connected) return connected
  return readConnectedPull(project, path, number, connected.saved, connected.checkout).catch(() =>
    problem('unavailable'),
  )
}
