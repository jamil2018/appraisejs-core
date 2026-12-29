import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type { LandProposal } from './land-review'

const execFile = promisify(execFileCallback)
const oid = /^[a-f0-9]{40}$/
const digest = /^[a-f0-9]{64}$/
const zero = '0'.repeat(40)

function checkedOid(value: string) {
  if (!oid.test(value)) throw new Error('The reviewed Git object changed.')
  return value
}

/** This is a closed, local-only Git operation; it has no checkout or remote command. */
export async function createLocalLandResolution(
  checkout: string,
  scope: string,
  reviewedRevision: string,
  reviewed: LandProposal,
  files: Map<string, string>,
  revalidate: () => Promise<void>,
) {
  if (!digest.test(scope) || !digest.test(reviewedRevision)) throw new Error('The review receipt is invalid.')
  const ref = `refs/heads/appraise/land-resolution/${scope}/${reviewedRevision}`
  const scratch = await mkdtemp(join(tmpdir(), 'appraise-land-resolution-'))
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0',
    GIT_INDEX_FILE: join(scratch, 'index'),
    GIT_AUTHOR_NAME: 'AppraiseJS local resolution',
    GIT_AUTHOR_EMAIL: 'local-resolution@appraisejs.invalid',
    GIT_COMMITTER_NAME: 'AppraiseJS local resolution',
    GIT_COMMITTER_EMAIL: 'local-resolution@appraisejs.invalid',
  }
  async function git(...args: string[]) {
    const result = await execFile('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      cwd: checkout,
      env,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
    })
    return String(result.stdout).trim()
  }
  try {
    await git('read-tree', checkedOid(reviewed.evidence.base))
    if (reviewed.validation.changedPaths.length !== 2) throw new Error('The resolution has an unexpected file scope.')
    for (const [index, relative] of reviewed.validation.changedPaths.entries()) {
      const content = files.get(relative)
      if (
        content === undefined ||
        !/^(?:manifest\.json|(?:test-cases|locators)\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json)$/.test(relative)
      )
        throw new Error('The resolution contains an unsupported file.')
      const filename = join(scratch, `blob-${index}`)
      await writeFile(filename, content, { mode: 0o600, flag: 'wx' })
      const blob = checkedOid(await git('hash-object', '-w', '--', filename))
      await git('update-index', '--add', '--cacheinfo', `100644,${blob},appraise/collaboration/${relative}`)
    }
    const tree = checkedOid(await git('write-tree'))
    const existing = await git('rev-parse', '--verify', '--quiet', ref).catch(() => '')
    async function verifiedExisting(commit: string) {
      const lines = (await git('cat-file', '-p', checkedOid(commit))).split('\n')
      if (
        lines[0] !== `tree ${tree}` ||
        lines[1] !== `parent ${reviewed.evidence.base}` ||
        lines[2] !== `parent ${reviewed.evidence.head}`
      )
        throw new Error('A local resolution branch already exists with different content.')
      return { branch: ref.slice('refs/heads/'.length), commit, created: false as const }
    }
    await revalidate()
    if (existing) return await verifiedExisting(existing)
    const commit = checkedOid(
      await git(
        'commit-tree',
        tree,
        '-p',
        checkedOid(reviewed.evidence.base),
        '-p',
        checkedOid(reviewed.evidence.head),
        '-m',
        `Resolve ${reviewed.kind === 'test-case' ? 'scenario title' : 'locator name'} using ${reviewed.selected} label`,
      ),
    )
    try {
      await revalidate()
      await git('update-ref', ref, commit, zero)
      return { branch: ref.slice('refs/heads/'.length), commit, created: true as const }
    } catch {
      const raced = await git('rev-parse', '--verify', '--quiet', ref).catch(() => '')
      if (raced) return await verifiedExisting(raced)
      throw new Error('The local resolution branch could not be created.')
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
