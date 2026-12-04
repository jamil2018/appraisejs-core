import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

import {
  githubActionsWorkflow,
  playwrightWorkflowPath,
  playwrightWorkflowTrigger,
} from '@/lib/project-export/playwright-project'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { cliReply } from './gh-draft'
import { localCheckout, validBranch } from './github-setup'
import { readGithubSetupPreference } from './preferences'

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const actor = z.object({ id, login: z.string() })
const repo = z.object({
  id,
  full_name: z.string(),
  default_branch: z.string().refine(validBranch),
  archived: z.boolean(),
  disabled: z.boolean(),
})
const ref = z.object({ name: z.string(), commit: z.object({ sha }) })
const workflow = z.object({ id, path: z.string(), state: z.string() })
const workflowFile = z.object({
  path: z.literal(playwrightWorkflowPath),
  type: z.literal('file'),
  encoding: z.literal('base64'),
  size: z.number().int().nonnegative(),
  sha,
  content: z.string(),
})
const run = z.object({
  id,
  run_attempt: id,
  workflow_id: id,
  repository: z.object({ id }),
  head_repository: z.object({ id }),
  head_branch: z.string(),
  head_sha: sha,
  event: z.literal(playwrightWorkflowTrigger),
  status: z.string(),
  conclusion: z.string().nullable(),
})
const count = z.number().int().nonnegative()
const listWorkflows = z.object({ total_count: count, workflows: z.array(workflow).max(100) })
const listRuns = z.object({ total_count: count, workflow_runs: z.array(run).max(100) })
const positiveDecimal = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .transform(Number)
  .pipe(id)
const selection = z
  .object({
    scope: z.string().regex(/^[0-9a-f]{64}$/),
    run: positiveDecimal.optional(),
    attempt: positiveDecimal.optional(),
  })
  .refine(value => Boolean(value.run) === Boolean(value.attempt))

type Problem =
  | 'unconnected'
  | 'unavailable'
  | 'reconnect'
  | 'account-changed'
  | 'repository-changed'
  | 'not-registered'
  | 'stale-workflow'
  | 'stale-revision'
  | 'mismatched-run'
type RunReading = { id: number; attempt: number; status: string }
export type ActionsStatus =
  | { state: Problem }
  | {
      state: 'observed'
      repository: string
      branch: string
      revision: string
      scope: string
      runs: RunReading[]
      exact?: RunReading
    }

class ReadError extends Error {
  constructor(readonly state: Problem) {
    super(state)
  }
}

async function executablePath() {
  const paths =
    process.env.APPRAISE_GITHUB_CLI_PATH === undefined
      ? ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
      : [process.env.APPRAISE_GITHUB_CLI_PATH]
  for (const path of paths) {
    if (!isAbsolute(path)) break
    const executable = await realpath(path).catch(() => null)
    if (!executable) continue
    const metadata = await stat(executable)
    if (metadata.isFile() && (metadata.mode & 0o111) !== 0) return executable
  }
  throw new ReadError('unavailable')
}

function runReading(value: z.infer<typeof run>): RunReading {
  const { status, conclusion } = value
  let label = 'Status unavailable'
  if (status === 'completed') {
    if (conclusion === 'success') label = 'Passed'
    else if (conclusion === 'failure') label = 'Failed'
    else if (conclusion === 'cancelled') label = 'Cancelled'
    else if (conclusion === 'timed_out') label = 'Timed out'
    else if (conclusion === 'skipped') label = 'Skipped'
    else label = 'Completed · no pass/fail conclusion verified'
  } else if (conclusion === null) {
    if (['queued', 'requested', 'pending', 'waiting'].includes(status)) label = 'Queued'
    else if (status === 'in_progress') label = 'In progress'
  }
  return { id: value.id, attempt: value.run_attempt, status: label }
}

/** One scoped observation. This service only issues GETs and never associates a hosted run with an Appraise report. */
export async function readActionsStatus(
  project: ActiveProjectContext,
  query: { scope?: unknown; run?: unknown; attempt?: unknown },
): Promise<ActionsStatus> {
  const pinned = Object.values(query).some(value => value !== undefined) ? selection.safeParse(query) : null
  if (pinned && !pinned.success) return { state: 'mismatched-run' }
  try {
    const saved = await readGithubSetupPreference(project)
    const path = project.kind === 'LOCAL_WORKSPACE' ? project.canonicalPath : null
    if (!saved || !path) return { state: 'unconnected' }
    const preference = saved
    if (process.env.APPRAISE_GITHUB_CLI_ENABLED !== '1') return { state: 'unavailable' }
    const repository = preference.repository.toLowerCase()
    const checkout = await localCheckout(path, repository)
    if (!checkout.ok) return { state: 'repository-changed' }
    const executable = await executablePath()
    const api = '/repos/' + repository
    const branch = preference.branch
    async function read<T>(endpoint: string, schema: z.ZodType<T>, missing: Problem = 'unavailable') {
      const reply = await cliReply(executable, endpoint)
      if (reply.status === 401) throw new ReadError('reconnect')
      if (reply.status === 404) throw new ReadError(missing)
      if (reply.status !== 200) throw new ReadError('unavailable')
      const result = schema.safeParse(JSON.parse(reply.body))
      if (!result.success) throw new ReadError(missing)
      return result.data
    }

    async function checkActor() {
      const user = await read('/user', actor, 'reconnect')
      if (user.id !== preference.accountId || user.login.toLowerCase() !== preference.account.toLowerCase())
        throw new ReadError('account-changed')
    }
    async function checkRepo() {
      const remote = await read(api, repo)
      if (remote.id !== preference.repositoryId || remote.full_name.toLowerCase() !== repository)
        throw new ReadError('repository-changed')
      if (remote.archived || remote.disabled) throw new ReadError('unavailable')
      return remote
    }
    async function readRevision(key: string) {
      const branchRef = await read(api + '/branches/' + encodeURIComponent(key), ref, 'stale-revision')
      if (branchRef.name !== key) throw new ReadError('stale-revision')
      return branchRef.commit.sha
    }
    async function findWorkflow() {
      const found = await read(api + '/actions/workflows?per_page=100', listWorkflows)
      if (found.total_count !== found.workflows.length) throw new ReadError('unavailable')
      const registered = found.workflows.filter(entry => entry.path === playwrightWorkflowPath)
      if (registered.length > 1) throw new ReadError('stale-workflow')
      return registered[0]
    }
    async function checkWorkflowFile(revision: string) {
      const file = await read(
        api + '/contents/' + playwrightWorkflowPath + '?ref=' + revision,
        workflowFile,
        'stale-workflow',
      )
      const canonical = githubActionsWorkflow()
      const content = file.content.replace(/[\r\n]/g, '')
      const expected = Buffer.from(canonical)
      const blob = createHash('sha1')
        .update('blob ' + expected.length + '\0')
        .update(expected)
        .digest('hex')
      if (content !== expected.toString('base64') || file.size !== expected.length || file.sha !== blob)
        throw new ReadError('stale-workflow')
    }

    await checkActor()
    const remote = await checkRepo()
    const [revision, defaultRevision, registered] = await Promise.all([
      readRevision(branch),
      remote.default_branch === branch ? null : readRevision(remote.default_branch),
      findWorkflow(),
    ])
    if (!registered) return { state: 'not-registered' }
    if (registered.state !== 'active') return { state: 'stale-workflow' }
    const scope = createHash('sha256')
      .update(
        JSON.stringify([
          project.id,
          project.canonicalIdentity,
          preference,
          revision,
          remote.default_branch,
          defaultRevision,
          registered.id,
        ]),
      )
      .digest('hex')
    if (pinned && pinned.data.scope !== scope) return { state: 'stale-revision' }
    await Promise.all([checkWorkflowFile(revision), defaultRevision ? checkWorkflowFile(defaultRevision) : null])

    const checkRun = (item: z.infer<typeof run>) => {
      if (
        item.workflow_id !== registered.id ||
        item.repository.id !== remote.id ||
        item.head_repository.id !== remote.id ||
        item.head_branch !== branch ||
        item.head_sha !== revision
      )
        throw new ReadError('mismatched-run')
      return runReading(item)
    }
    const runs: RunReading[] = []
    let exact: RunReading | undefined
    const request = pinned?.data
    if (request?.run && request.attempt) {
      const item = await read(
        api + '/actions/runs/' + request.run + '/attempts/' + request.attempt,
        run,
        'mismatched-run',
      )
      if (item.id !== request.run || item.run_attempt !== request.attempt) return { state: 'mismatched-run' }
      exact = checkRun(item)
    } else {
      const params = new URLSearchParams({
        branch,
        head_sha: revision,
        event: playwrightWorkflowTrigger,
        per_page: '100',
      })
      const result = await read(
        api + '/actions/workflows/' + registered.id + '/runs?' + params,
        listRuns,
        'mismatched-run',
      )
      if (result.total_count !== result.workflow_runs.length) return { state: 'unavailable' }
      for (const item of result.workflow_runs) runs.push(checkRun(item))
      if (new Set(runs.map(item => item.id)).size !== runs.length) return { state: 'mismatched-run' }
    }

    const [finalRemote, finalRevision, finalDefault, finalWorkflow, finalPreference, finalCheckout] = await Promise.all(
      [
        checkRepo(),
        readRevision(branch),
        defaultRevision ? readRevision(remote.default_branch) : null,
        findWorkflow(),
        readGithubSetupPreference(project),
        localCheckout(path, repository),
        checkActor(),
      ],
    )
    if (JSON.stringify(preference) !== JSON.stringify(finalPreference) || !finalCheckout.ok)
      return { state: 'repository-changed' }
    if (
      finalRevision !== revision ||
      finalDefault !== defaultRevision ||
      finalRemote.default_branch !== remote.default_branch
    )
      return { state: 'stale-revision' }
    if (finalWorkflow?.id !== registered.id || finalWorkflow.state !== 'active') return { state: 'stale-workflow' }
    return { state: 'observed', repository, branch, revision, scope, runs, exact }
  } catch (error) {
    return { state: error instanceof ReadError ? error.state : 'unavailable' }
  }
}
