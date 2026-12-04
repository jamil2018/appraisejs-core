import { createHash } from 'node:crypto'
import { z } from 'zod'

import { playwrightExportDirectory, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'
import { ServiceError } from '@/services/shared/errors'
import type { CiSetupDraftTransport } from './ci-setup-pr'

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const positiveId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const repo = z.object({ id: positiveId, full_name: z.string() })
const ref = z.object({ ref: z.string(), object: z.object({ type: z.literal('commit'), sha }) })
const commit = z.object({ sha, tree: z.object({ sha }), parents: z.array(z.object({ sha })), message: z.string() })
const entry = z.object({ path: z.string().min(1), mode: z.string(), type: z.enum(['tree', 'blob', 'commit']), sha })
const tree = z.object({ sha, truncated: z.literal(false), tree: z.array(entry) })
const pullSide = z.object({ ref: z.string(), sha, repo })
const pulls = z
  .array(
    z.object({
      number: positiveId,
      state: z.string(),
      draft: z.boolean(),
      body: z.string().nullable(),
      head: pullSide,
      base: pullSide,
    }),
  )
  .max(1)

export type GithubCiDestination = Readonly<{
  projectId: string
  repository: string
  repositoryId: number
  baseBranch: string
}>

const conflict = () =>
  new ServiceError(
    'The approved GitHub repository, base, files, or setup branch changed. Verify the destination and open a fresh review.',
    'CONFLICT',
    409,
  )
const unavailable = () =>
  new ServiceError('GitHub setup could not be verified. Check the authorized repository connection.', 'CONFLICT', 409)
const uncertain = () =>
  new ServiceError(
    'GitHub did not confirm the write. Confirm this same review again to check for the existing branch or draft.',
    'CONFLICT',
    409,
  )

export function configuredGithubCiSetup(projectId: string, baseBranch: string) {
  const env = process.env
  const repository = env.APPRAISE_CI_GITHUB_REPO?.toLowerCase()
  const repositoryId = positiveId.safeParse(Number(env.APPRAISE_CI_GITHUB_REPO_ID))
  const token = env.APPRAISE_CI_GITHUB_TOKEN
  if (
    env.APPRAISE_CI_GITHUB_ENABLED !== '1' ||
    env.APPRAISE_CI_GITHUB_PROJECT_ID !== projectId ||
    env.APPRAISE_CI_GITHUB_BASE !== baseBranch ||
    !repositoryId.success ||
    !repository ||
    !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9_.-]*$/.test(repository) ||
    !token ||
    !/^[\x21-\x7e]+$/.test(token)
  )
    return null

  const destination = { projectId, repository, repositoryId: repositoryId.data, baseBranch }
  return { destination, transport: githubCiSetupTransport(destination, token) }
}

const blobSha = (content: string) =>
  createHash('sha1')
    .update('blob ' + Buffer.byteLength(content) + '\0')
    .update(content)
    .digest('hex')

type RequestGithub = <T>(
  endpoint: string,
  schema: z.ZodType<T>,
  body?: unknown,
  allowMissing?: boolean,
) => Promise<T | null>

function githubCiSetupTransport(destination: GithubCiDestination, token: string): CiSetupDraftTransport {
  const prefix = 'https://api.github.com/repos/' + destination.repository
  return reviewedGithubCiSetupTransport(destination, request)

  async function request<T>(endpoint: string, schema: z.ZodType<T>, body?: unknown, allowMissing = false) {
    try {
      const response = await fetch(prefix + endpoint, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'x-github-api-version': '2022-11-28',
        },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (allowMissing && response.status === 404) return null
      if (!response.ok || (body === undefined && response.headers.has('link'))) throw unavailable()
      const parsed = schema.safeParse(await response.json())
      if (!parsed.success) throw unavailable()
      return parsed.data
    } catch {
      throw unavailable()
    }
  }
}

export function reviewedGithubCiSetupTransport(
  destination: GithubCiDestination,
  request: RequestGithub,
): CiSetupDraftTransport {
  const isRepository = (remote: z.infer<typeof repo>) =>
    remote.id === destination.repositoryId && remote.full_name.toLowerCase() === destination.repository

  async function readRef(branch: string, allowMissing = false) {
    const result = await request(
      '/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/'),
      ref,
      undefined,
      allowMissing,
    )
    if (result && result.ref !== 'refs/heads/' + branch) throw conflict()
    return result?.object.sha
  }

  async function readTree(shaValue: string) {
    const result = (await request('/git/trees/' + shaValue + '?recursive=1', tree))!
    if (result.sha !== shaValue || new Set(result.tree.map(file => file.path)).size !== result.tree.length)
      throw conflict()
    return result.tree
  }

  return {
    async createDraft(intent, recheck) {
      if (
        intent.projectId !== destination.projectId ||
        intent.baseBranch !== destination.baseBranch ||
        !sha.safeParse(intent.baseCommit).success
      )
        throw conflict()

      // The local review is always revalidated, but a fresh checkout of the same
      // approved export must reconcile the same provider-side operation.
      const operationId = createHash('sha256')
        .update(
          JSON.stringify([
            'appraise.github-ci-setup/v1',
            destination.repositoryId,
            intent.projectId,
            intent.baseBranch,
            intent.baseCommit,
            intent.exportFingerprint,
          ]),
        )
        .digest('hex')
      const branch = 'appraise/ci-' + operationId
      const marker = '<!-- appraise-ci-setup:' + operationId + ' -->'
      const message = 'Set up AppraiseJS Playwright CI\n\n' + marker
      const files = Array.from(intent.files, ([path, content]) => ({ path, content, mode: '100644', type: 'blob' }))
      const directory = playwrightExportDirectory + '/'
      const allowed = /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/
      if (
        !intent.files.has(playwrightWorkflowPath) ||
        files.some(
          ({ path }) =>
            !allowed.test(path) ||
            path.split('/').some(part => part === '.' || part === '..') ||
            (path !== playwrightWorkflowPath && !path.startsWith(directory)),
        ) ||
        new Set(files.map(file => file.path.toLowerCase())).size !== files.length
      )
        throw conflict()

      async function checkedBaseTip() {
        await recheck()
        const remote = await request('', repo)
        if (!remote || !isRepository(remote)) throw conflict()
        return readRef(intent.baseBranch)
      }

      async function checkBase() {
        if ((await checkedBaseTip()) !== intent.baseCommit) throw conflict()
      }

      async function getCommit(expected: string) {
        const result = (await request('/git/commits/' + expected, commit))!
        if (result.sha !== expected) throw conflict()
        return result
      }

      const initialBase = await checkedBaseTip()
      const base = await getCommit(intent.baseCommit)
      const baseEntries = await readTree(base.tree.sha)
      const workflow = playwrightWorkflowPath.toLowerCase()
      if (
        baseEntries.some(({ path, type }) => {
          const lower = path.toLowerCase()
          return (
            lower === playwrightExportDirectory ||
            lower.startsWith(directory) ||
            lower === workflow ||
            (workflow.startsWith(lower + '/') && (type !== 'tree' || lower !== path)) ||
            lower.startsWith(workflow + '/')
          )
        })
      )
        throw conflict()

      const expectedEntries = new Map(
        baseEntries
          .filter(file => file.type !== 'tree')
          .map(file => [file.path, [file.mode, file.type, file.sha].join(':')]),
      )
      for (const file of files) expectedEntries.set(file.path, '100644:blob:' + blobSha(file.content))

      async function verifyTree(candidate: string) {
        const entries = await readTree(candidate)
        const actual = entries.filter(file => file.type !== 'tree')
        const directories = new Set<string>()
        for (const path of expectedEntries.keys()) {
          let separator = path.lastIndexOf('/')
          while (separator !== -1) {
            directories.add(path.slice(0, separator))
            separator = path.lastIndexOf('/', separator - 1) // a leading slash is disallowed for exported paths
            if (separator === 0) break
          }
        }
        if (entries.some(file => file.type === 'tree' && !directories.has(file.path))) throw conflict()
        if (
          actual.length !== expectedEntries.size ||
          actual.some(file => expectedEntries.get(file.path) !== [file.mode, file.type, file.sha].join(':'))
        )
          throw conflict()
      }

      async function verifyCommit(tip: string) {
        const candidate = await getCommit(tip)
        if (
          candidate.message !== message ||
          candidate.parents.length !== 1 ||
          candidate.parents[0].sha !== intent.baseCommit
        )
          throw conflict()
        await verifyTree(candidate.tree.sha)
      }

      const query = new URLSearchParams({
        state: 'all',
        head: destination.repository.split('/')[0] + ':' + branch,
        per_page: '100',
      })
      let tip = await readRef(branch, true)
      if (!tip) {
        if (initialBase !== intent.baseCommit) throw conflict()
        // A removed branch can still have a historical PR. Never replace it.
        if ((await request('/pulls?' + query, pulls))!.length) throw conflict()
        const createdTree = (await request('/git/trees', z.object({ sha }), { base_tree: base.tree.sha, tree: files }))!
        await verifyTree(createdTree.sha)
        const author = {
          name: 'AppraiseJS',
          email: 'appraisejs@users.noreply.github.com',
          date: '2000-01-01T00:00:00Z',
        }
        const createdCommit = (await request('/git/commits', z.object({ sha }), {
          message,
          tree: createdTree.sha,
          parents: [intent.baseCommit],
          author,
          committer: author,
        }))!
        await verifyCommit(createdCommit.sha)
        await checkBase()
        try {
          await request('/git/refs', ref, { ref: 'refs/heads/' + branch, sha: createdCommit.sha })
        } catch (error) {
          if (
            error instanceof ServiceError &&
            (error.code === 'UNAUTHORIZED' || error.details?.setupWriteNotDispatched === true)
          )
            throw error
          // First reconcile the exact ref. A failed response can still have created it.
        }
        tip = await readRef(branch, true).catch(() => {
          throw uncertain()
        })
        if (!tip) throw uncertain()
        if (tip !== createdCommit.sha) throw conflict()
      } else {
        await verifyCommit(tip)
      }

      const exactTip = tip
      async function findDraft() {
        const existing = (await request('/pulls?' + query, pulls))![0]
        if (!existing) return null
        if (
          existing.state !== 'open' ||
          !existing.draft ||
          existing.body !== marker ||
          !isRepository(existing.head.repo) ||
          !isRepository(existing.base.repo) ||
          existing.head.ref !== branch ||
          existing.head.sha !== exactTip ||
          existing.base.ref !== intent.baseBranch
        )
          throw conflict()
        const currentBase = await checkedBaseTip()
        if ((await readRef(branch)) !== exactTip) throw conflict()
        const baseChanged = currentBase !== intent.baseCommit || existing.base.sha !== intent.baseCommit
        return {
          operationId,
          draftId: String(existing.number),
          branch,
          baseBranch: intent.baseBranch,
          baseCommit: intent.baseCommit,
          commit: exactTip,
          status: baseChanged ? ('base-changed' as const) : ('draft' as const),
        }
      }

      const existing = await findDraft()
      if (existing) return existing
      await checkBase()
      if ((await readRef(branch)) !== exactTip) throw conflict()
      try {
        await request('/pulls', z.object({ number: positiveId }), {
          title: 'Set up AppraiseJS Playwright CI',
          body: marker,
          head: branch,
          base: intent.baseBranch,
          draft: true,
        })
      } catch (error) {
        if (
          error instanceof ServiceError &&
          (error.code === 'UNAUTHORIZED' || error.details?.setupWriteNotDispatched === true)
        )
          throw error
        // Never replay the create in this request. The provider may already have opened the draft.
      }
      const confirmed = await findDraft().catch(error => {
        if (error instanceof ServiceError && error.message === conflict().message) throw error
        throw uncertain()
      })
      if (!confirmed) throw uncertain()
      return confirmed
    },
  }
}
