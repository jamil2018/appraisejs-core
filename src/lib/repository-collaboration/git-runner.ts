import { execFile as execFileCallback } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'

import { sanitizeGitDiagnostic } from './git-diagnostics'

function reviewEnvironment(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0',
  }
}

const execFile = promisify(execFileCallback)
const commandTimeoutMs = 30_000
const commandBufferBytes = 1_048_576

export type GitInvocation =
  | { kind: 'rev-parse'; args: readonly string[] }
  | { kind: 'symbolic-ref'; args: readonly string[] }
  | { kind: 'status' }
  | { kind: 'ci-review-root' }
  | { kind: 'ci-review-head' }
  | { kind: 'ci-review-branch' }
  | { kind: 'ci-review-tree'; commit: string }
  | { kind: 'ci-review-index' }
  | { kind: 'ci-review-index-flags' }
  | { kind: 'ci-review-full-tree'; commit: string }
  | { kind: 'ci-review-blob'; object: string }
  | { kind: 'ci-review-merge-bases'; head: string; base: string }
  | { kind: 'ci-review-worktree-status' }
  | { kind: 'ci-review-untracked' }
  | { kind: 'ci-review-shallow' }
  | { kind: 'ci-review-ancestor'; older: string; newer: string }
  | { kind: 'ci-review-history'; base: string; head: string; limit: number }
  | { kind: 'ci-review-before'; head: string; iso: string }
  | { kind: 'diff-names'; range?: string; cached?: boolean }
  | { kind: 'unmerged-paths' }
  | { kind: 'remote-url'; remote: string }
  | { kind: 'remote-push-urls'; remote: string }
  | { kind: 'fetch'; remote: string; branch: string }
  | { kind: 'fetch-tracking-ref'; remote: string; branch: string }
  | { kind: 'fetch-operation-ref'; remote: string; branch: string; destinationRef: string }
  | { kind: 'merge-fast-forward'; commit: string }
  | { kind: 'merge-no-commit'; commit: string }
  | { kind: 'add-collaboration' }
  | { kind: 'restore-collaboration-index' }
  | { kind: 'commit-collaboration'; message: string }
  | { kind: 'commit-merge-collaboration'; message: string }
  | { kind: 'push-commit'; remote: string; branch: string; commit: string }
  | { kind: 'ls-remote'; remote: string; branch: string }
  | { kind: 'collaboration-manifest-entry'; commit: string }
  | { kind: 'collaboration-manifest'; commit: string }
  | { kind: 'incoming-commits'; base: string; head: string; limit: number }
  | { kind: 'merge-base'; left: string; right: string }
  | { kind: 'merge-base-is-ancestor'; older: string; newer: string }
  | { kind: 'worktree-add-detached'; worktreePath: string; commit: string }
  | { kind: 'worktree-remove'; worktreePath: string; force?: boolean }

type InvocationFor<Kind extends GitInvocation['kind']> = Extract<GitInvocation, { kind: Kind }>
type ArgumentBuilders = { [Kind in GitInvocation['kind']]: (input: InvocationFor<Kind>) => string[] }

const argumentBuilders: ArgumentBuilders = {
  'rev-parse': input => ['rev-parse', ...input.args],
  'symbolic-ref': input => ['symbolic-ref', '--quiet', '--short', ...input.args],
  'ci-review-root': () => ['rev-parse', '--show-toplevel'],
  'ci-review-head': () => ['rev-parse', '--verify', 'HEAD^{commit}'],
  'ci-review-branch': () => ['symbolic-ref', '--quiet', 'HEAD'],
  'ci-review-tree': input => ['ls-tree', '-rz', '--name-only', input.commit],
  'ci-review-index': () => ['ls-files', '--stage', '-z'],
  'ci-review-index-flags': () => ['ls-files', '--stage', '--debug', '-z'],
  'ci-review-full-tree': input => ['ls-tree', '-r', '-z', '--full-tree', input.commit],
  'ci-review-blob': input => ['cat-file', 'blob', input.object],
  'ci-review-merge-bases': input => ['merge-base', '--all', input.head, input.base],
  'ci-review-worktree-status': () => ['status', '--porcelain=v1', '-z', '--untracked-files=normal'],
  'ci-review-untracked': () => ['ls-files', '--others', '--exclude-standard', '-z'],
  'ci-review-shallow': () => ['rev-parse', '--is-shallow-repository'],
  'ci-review-ancestor': input => ['merge-base', '--is-ancestor', input.older, input.newer],
  'ci-review-history': input => [
    'log',
    '-z',
    '--format=%x00%H%x00%P%x00%s',
    '--topo-order',
    '--diff-merges=first-parent',
    '--root',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--max-count=' + input.limit,
    `${input.base}..${input.head}`,
  ],
  'ci-review-before': input => ['rev-list', '--first-parent', '-1', '--before=' + input.iso, input.head],
  status: () => ['status', '--porcelain=v2', '-z', '--branch', '--ignored=matching'],
  'diff-names': input => [
    'diff',
    '--name-only',
    '-z',
    ...(input.cached ? ['--cached'] : []),
    ...(input.range ? [input.range] : []),
  ],
  'unmerged-paths': () => ['diff', '--name-only', '-z', '--diff-filter=U'],
  'remote-url': input => ['remote', 'get-url', input.remote],
  'remote-push-urls': input => ['remote', 'get-url', '--push', '--all', input.remote],
  fetch: input => ['fetch', '--no-tags', input.remote, `refs/heads/${input.branch}`],
  // FETCH_HEAD belongs to the engineer's own Git commands, so a background check must not replace it.
  'fetch-tracking-ref': input => [
    'fetch',
    '--no-tags',
    '--no-write-fetch-head',
    input.remote,
    `+refs/heads/${input.branch}:refs/remotes/${input.remote}/${input.branch}`,
  ],
  'fetch-operation-ref': input => [
    'fetch',
    '--no-tags',
    input.remote,
    `refs/heads/${input.branch}:${input.destinationRef}`,
  ],
  'merge-fast-forward': input => ['merge', '--ff-only', input.commit],
  'merge-no-commit': input => ['merge', '--no-ff', '--no-commit', input.commit],
  'add-collaboration': () => ['add', '--', 'appraise/collaboration'],
  'restore-collaboration-index': () => ['restore', '--staged', '--', 'appraise/collaboration'],
  'commit-collaboration': input => ['commit', '-m', input.message],
  'commit-merge-collaboration': input => ['commit', '-m', input.message],
  'push-commit': input => ['push', input.remote, `${input.commit}:refs/heads/${input.branch}`],
  'ls-remote': input => ['ls-remote', '--exit-code', input.remote, `refs/heads/${input.branch}`],
  'collaboration-manifest-entry': input => ['ls-tree', input.commit, '--', 'appraise/collaboration/manifest.json'],
  'collaboration-manifest': input => ['cat-file', 'blob', `${input.commit}:appraise/collaboration/manifest.json`],
  'incoming-commits': input => [
    'log',
    '-z',
    '--format=%H%x1f%an%x1f%aI%x1f%s',
    `--max-count=${input.limit}`,
    `${input.base}..${input.head}`,
  ],
  'merge-base': input => ['merge-base', input.left, input.right],
  'merge-base-is-ancestor': input => ['merge-base', '--is-ancestor', input.older, input.newer],
  'worktree-add-detached': input => ['worktree', 'add', '--detach', input.worktreePath, input.commit],
  'worktree-remove': input => ['worktree', 'remove', ...(input.force ? ['--force'] : []), input.worktreePath],
}

function argvFor(invocation: GitInvocation): string[] {
  return (argumentBuilders[invocation.kind] as (input: GitInvocation) => string[])(invocation)
}

export interface GitCommandResult {
  stdout: string
  stderr: string
  exitCode: number
}

export class GitCommandError extends Error {
  constructor(
    readonly invocation: GitInvocation,
    readonly exitCode: number | null,
    readonly diagnostic: string,
  ) {
    super(diagnostic || `Git ${invocation.kind} failed.`)
    this.name = 'GitCommandError'
  }
}

/**
 * Executes only Appraise-owned Git argument vectors. This intentionally does
 * not expose a generic command or shell escape hatch to callers or agents.
 */
export async function runGit(repositoryRoot: string, invocation: GitInvocation): Promise<GitCommandResult> {
  try {
    const readOnlyReview = invocation.kind.startsWith('ci-review-')
    const argv = argvFor(invocation)
    const result = await execFile(
      'git',
      readOnlyReview ? ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...argv] : argv,
      {
        ...(readOnlyReview
          ? {
              env: reviewEnvironment(),
            }
          : {}),
        cwd: repositoryRoot,
        windowsHide: true,
        timeout: invocation.kind === 'ci-review-root' || invocation.kind === 'ci-review-head' ? 2000 : commandTimeoutMs,
        maxBuffer: invocation.kind === 'ci-review-index-flags' ? 3 * commandBufferBytes : commandBufferBytes,
        encoding: 'utf8',
      },
    )
    // Git prints forward slashes on Windows. Callers compare this root with a native path.
    const stdout = invocation.kind === 'ci-review-root' ? path.normalize(String(result.stdout)) : String(result.stdout)
    return { stdout, stderr: String(result.stderr), exitCode: 0 }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { code?: number | string; stdout?: string; stderr?: string }
    const diagnostic = sanitizeGitDiagnostic(
      [failure.message, failure.stderr, failure.stdout].filter(Boolean).join('\n'),
    )
    throw new GitCommandError(invocation, typeof failure.code === 'number' ? failure.code : null, diagnostic)
  }
}

export async function runGitAllowFailure(repositoryRoot: string, invocation: GitInvocation): Promise<GitCommandResult> {
  try {
    return await runGit(repositoryRoot, invocation)
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error
    return { stdout: '', stderr: error.diagnostic, exitCode: error.exitCode ?? 1 }
  }
}

// Read only full, validated object IDs through stdin. Never include blob data
// or Git diagnostics in exceptions handed to the application.
function batch(root: string, ids: string[], flag: '--batch-check' | '--batch', maxBuffer: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const fail = () => reject(Error('Local source unavailable'))
    const child = execFileCallback(
      'git',
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'cat-file', flag],
      {
        cwd: root,
        encoding: 'buffer',
        env: reviewEnvironment(),
        windowsHide: true,
        timeout: 10000,
        maxBuffer,
      },
      (err, stdout) => (err ? fail() : resolve(stdout)),
    )
    child.stdin?.on('error', fail)
    child.stdin?.end(ids.join('\n') + '\n')
  })
}

export async function readSourceBlobs(root: string, ids: string[]) {
  const result = new Map<string, string>()
  if (!ids.length) return result
  if (ids.length > 5000 || ids.some(id => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)))
    throw Error('Invalid object selection')
  const headers = (await batch(root, ids, '--batch-check', commandBufferBytes)).toString().trimEnd().split('\n')
  let total = 0
  const selected = ids.filter((id, i) => {
    const header = headers[i]?.split(' ')
    const size = Number(header?.[2])
    if (
      header?.[0] !== id ||
      header[1] !== 'blob' ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > 196608 ||
      total + size > 16 * 1024 * 1024
    )
      return false
    total += size
    return true
  })
  if (!selected.length) return result
  const bytes = await batch(root, selected, '--batch', total + commandBufferBytes)
  let offset = 0
  for (const id of selected) {
    const end = bytes.indexOf(10, offset)
    if (end < offset) throw Error('Missing Git object')
    const [hash, type, length] = bytes.toString('ascii', offset, end).split(' ')
    const size = Number(length)
    if (hash !== id || type !== 'blob' || !Number.isSafeInteger(size) || size < 0 || size > 196608)
      throw Error('Invalid Git object')
    const data = bytes.subarray(end + 1, end + 1 + size)
    offset = end + size + 2
    if (
      bytes[offset - 1] !== 10 ||
      createHash(id.length === 40 ? 'sha1' : 'sha256')
        .update('blob ' + size + '\0')
        .update(data)
        .digest('hex') !== id
    )
      throw Error('Unverified Git object')
    result.set(id, data.toString('utf8'))
  }
  return result
}
