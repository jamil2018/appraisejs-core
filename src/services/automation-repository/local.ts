import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { ServiceError } from '@/services/shared/errors'
import type { RepositorySnapshot } from './types'

const maxOutput = 8 * 1024 * 1024
const maxFile = 10 * 1024 * 1024
const maxTotal = 30 * 1024 * 1024
const invalid = (message: string) => new ServiceError(message, 'VALIDATION', 400)
const conflict = (message: string) => new ServiceError(message, 'CONFLICT', 409)

class CommandFailure extends Error {
  constructor(
    readonly code: number,
    readonly detail: string,
  ) {
    super(detail)
  }
}

async function run(command: string, args: string[], input?: Buffer, extraEnv: Record<string, string | undefined> = {}) {
  const environment = { ...process.env }
  for (const name of Object.keys(environment)) {
    if (
      !/^(?:HOME|USER|LOGNAME|PATH|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|SystemRoot|ComSpec|PATHEXT|APPDATA|LOCALAPPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL))$/i.test(
        name,
      )
    )
      delete environment[name]
  }
  Object.assign(environment, {
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_LFS_SKIP_SMUDGE: '1',
    ...extraEnv,
  })
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(command, args, { env: environment, stdio: ['pipe', 'pipe', 'pipe'], shell: false })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => child.kill(), 30_000)
    const add = (chunks: Buffer[], bytes: Buffer) => {
      size += bytes.length
      if (size > maxOutput) child.kill()
      else chunks.push(bytes)
    }
    child.stdout.on('data', (bytes: Buffer) => add(stdout, bytes))
    child.stderr.on('data', (bytes: Buffer) => add(stderr, bytes))
    child.on('error', reject)
    child.stdin.on('error', () => {
      // A missing command can close stdin before end() completes.
    })
    child.on('close', code => {
      clearTimeout(timer)
      const output = Buffer.concat(stdout)
      if (code === 0 && size <= maxOutput) resolve(output)
      else reject(new CommandFailure(code ?? -1, Buffer.concat(stderr).toString('utf8').slice(0, 500)))
    })
    child.stdin.end(input)
  })
}

function git(root: string, args: string[], input?: Buffer, env?: Record<string, string | undefined>) {
  return run(
    'git',
    ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', root, ...args],
    input,
    env,
  )
}

async function gitText(root: string, args: string[], input?: Buffer, env?: Record<string, string | undefined>) {
  return (await git(root, args, input, env)).toString('utf8').trim()
}

async function headAndBranch(root: string) {
  const ref = await gitText(root, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')
  if (!ref.startsWith('refs/heads/')) throw invalid('Check out a branch before publishing automation.')
  const branch = ref.slice('refs/heads/'.length)
  const head = await gitText(root, ['rev-parse', '--verify', 'HEAD']).catch(() => '')
  return { ref, branch, head }
}

async function canonicalRoot(candidate: string) {
  if (!path.isAbsolute(candidate)) throw invalid('Enter the absolute path to a Git repository.')
  const real = await realpath(candidate).catch(() => {
    throw invalid('Choose an existing local Git folder.')
  })
  const root = await gitText(real, ['rev-parse', '--show-toplevel']).catch(() => {
    throw invalid('This folder is not a Git repository.')
  })
  if ((await realpath(root)) !== real) throw invalid('Choose the repository root folder.')
  if ((await gitText(real, ['rev-parse', '--show-object-format'])) !== 'sha1')
    throw invalid('Choose a Git repository using SHA-1 object IDs.')
  return real
}

// Never run arbitrary checkout code from a server action. Where a repository requires
// commit checks, leave committing to the user's normal Git workflow.
async function checkCommitPolicy(root: string) {
  const hooks = (await run('git', ['-C', root, 'rev-parse', '--git-path', 'hooks/pre-commit'])).toString('utf8').trim()
  const directory = path.dirname(path.resolve(root, hooks))
  for (const hook of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'reference-transaction']) {
    const info = await maybeStat(path.join(/* turbopackIgnore: true */ directory, hook))
    if (info && (process.platform === 'win32' || info.isSymbolicLink() || (info.mode & 0o111) !== 0))
      throw conflict(
        'This checkout uses Git commit hooks. Download tests from Export & CI and commit them through your usual Git workflow.',
      )
  }
}

type TreeEntry = { mode: string; object: string }
async function trackedEntries(root: string, head: string) {
  const result = new Map<string, TreeEntry>()
  if (!head) return result
  const output = await git(root, ['ls-tree', '-rz', '--full-tree', head])
  for (const record of output.toString('utf8').split('\0')) {
    if (!record) continue
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([^\0]+)$/u.exec(record)
    if (!match || result.has(match[4])) throw invalid('The Git tree contains an unsupported path.')
    result.set(match[4], { mode: match[1], object: match[3] })
  }
  return result
}

export async function inspectLocal(candidate: string): Promise<RepositorySnapshot & { root: string }> {
  const root = await canonicalRoot(candidate)
  const { branch, head } = await headAndBranch(root)
  const entries: Record<string, string> = Object.create(null)
  for (const [name, entry] of await trackedEntries(root, head)) {
    entries[name] = entry.mode === '100644' ? entry.object : 'unsafe'
  }
  return { root, branch, head, entries }
}

function validFileName(name: string) {
  const parts = name.split('/')
  return (
    name.length <= 1024 &&
    parts.every(
      part =>
        part.length > 0 &&
        part !== '.' &&
        part !== '..' &&
        part.toLowerCase() !== '.git' &&
        !part.startsWith('-') &&
        !/[\\:\u0000-\u001f\u007f]/u.test(part) &&
        !/[. ]$/u.test(part),
    )
  )
}

async function maybeStat(name: string) {
  return lstat(name).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
}

async function createParents(root: string, name: string, made: string[]) {
  const parts = name.split('/').slice(0, -1)
  let current = root
  for (const part of parts) {
    current = path.join(current, part)
    const info = await maybeStat(current)
    if (!info) {
      await mkdir(current, { mode: 0o700 })
      made.push(current)
    } else if (!info.isDirectory() || info.isSymbolicLink()) {
      throw conflict('The destination contains a link or non-directory parent.')
    }
  }
}

type Original = { name: string; bytes: Buffer | null; mode: number }

async function restoreOriginals(root: string, originals: Original[], expected: Map<string, string | null>) {
  const failures: string[] = []
  for (const item of originals.toReversed()) {
    const current = await maybeStat(path.join(root, item.name))
    const applied = expected.get(item.name)
    try {
      if (
        applied === null
          ? current !== null
          : !current?.isFile() ||
            current.isSymbolicLink() ||
            !(await readFile(path.join(root, item.name))).equals(Buffer.from(applied ?? ''))
      ) {
        failures.push(item.name)
        continue
      }
      if (item.bytes === null) await unlink(path.join(root, item.name))
      else await writeFile(path.join(root, item.name), item.bytes, { mode: item.mode })
    } catch {
      failures.push(item.name)
    }
  }
  return failures
}

/** Commits only reviewed file paths on the current branch. The caller supplies the exact reviewed HEAD. */
export async function publishLocal(
  candidate: string,
  branch: string,
  head: string,
  files: Map<string, string | null>,
  message: string,
): Promise<string> {
  if (!files.size || files.size > 1000) throw invalid('Choose a bounded set of automation files.')
  if (!message.trim() || message.length > 500 || /[\u0000-\u001f]/u.test(message))
    throw invalid('Enter a short commit message.')
  let size = 0
  for (const [name, content] of files) {
    if (!validFileName(name)) throw invalid('An automation path is unsafe.')
    size += Buffer.byteLength(content ?? '')
    if (size > maxTotal || (content !== null && Buffer.byteLength(content) > maxFile))
      throw invalid('Automation output is too large.')
  }
  const root = await canonicalRoot(candidate)
  await checkCommitPolicy(root)
  const current = await headAndBranch(root)
  if (current.branch !== branch || current.head !== head) throw conflict('The branch changed. Review the export again.')
  const dirty = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (dirty.length) throw conflict('Commit or stash existing checkout changes before publishing automation.')
  const entries = await trackedEntries(root, head)
  const originals: Original[] = []
  for (const [name, content] of files) {
    const entry = entries.get(name)
    if (entry && entry.mode !== '100644') throw conflict('An automation path is not an ordinary tracked file.')
    const info = await maybeStat(path.join(root, name))
    if (info && (!entry || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxFile))
      throw conflict('An automation path contains an untracked, linked or oversized file.')
    if (entry && !info) throw conflict('A tracked destination file is missing.')
    if (content === null && !entry) throw invalid('A requested deletion is not tracked.')
    originals.push({ name, bytes: info ? await readFile(path.join(root, name)) : null, mode: info?.mode ?? 0o644 })
  }

  const directory = await mkdtemp(path.join(tmpdir(), 'appraise-git-index-'))
  const temporaryIndex = path.join(directory, 'index')
  const env = { GIT_INDEX_FILE: temporaryIndex }
  const created: string[] = []
  const applied: Original[] = []
  let indexLock = ''
  let committed = false
  try {
    await git(root, head ? ['read-tree', head] : ['read-tree', '--empty'], undefined, env)
    for (const [name, content] of files) {
      if (content === null) await git(root, ['update-index', '--force-remove', '--', name], undefined, env)
      else {
        const blob = await gitText(root, ['hash-object', '-w', '--no-filters', '--stdin'], Buffer.from(content))
        await git(root, ['update-index', '--add', '--cacheinfo', '100644', blob, name], undefined, env)
      }
    }
    const tree = await gitText(root, ['write-tree'], undefined, env)
    const previousTree = head ? await gitText(root, ['rev-parse', head + '^{tree}']) : ''
    if (tree === previousTree) return head

    const indexPathValue = await gitText(root, ['rev-parse', '--git-path', 'index'])
    const indexPath = path.isAbsolute(indexPathValue) ? indexPathValue : path.resolve(root, indexPathValue)
    const lock = await open(indexPath + '.lock', constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    indexLock = indexPath + '.lock'
    await lock.close()
    const locked = await headAndBranch(root)
    if (
      locked.head !== head ||
      locked.branch !== branch ||
      (await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).length
    )
      throw conflict('The checkout changed during publication.')

    // Replacing the index from HEAD would drop flags even on unrelated files. Check under
    // index.lock because assume-unchanged (lowercase) and skip-worktree (S) can hide edits.
    const tracked = await gitText(root, ['ls-files', '-v', '-z'])
    if (tracked.split('\0').some(record => record && !record.startsWith('H ')))
      throw conflict('Use a full checkout without assume-unchanged or skip-worktree flags before publishing.')

    for (const item of originals) {
      const content = files.get(item.name)!
      if (content !== null && item.bytes?.equals(Buffer.from(content))) continue
      await createParents(root, item.name, created)
      const destination = path.join(root, item.name)
      const info = await maybeStat(destination)
      if (
        item.bytes === null
          ? info !== null
          : !info?.isFile() || info.isSymbolicLink() || !(await readFile(destination)).equals(item.bytes)
      )
        throw conflict('A destination changed during publication.')
      if (content === null) await unlink(destination)
      else {
        const temp = destination + '.appraise-' + randomUUID()
        try {
          await writeFile(temp, content, { mode: item.mode, flag: 'wx' })
          await rename(temp, destination)
        } finally {
          await rm(temp, { force: true })
        }
      }
      applied.push(item)
    }
    // Another writer can change files without Git. Detect any unrelated edit before creating the commit.
    const status = (await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).toString('utf8')
    const changed = status.split('\0').filter(Boolean)
    if (changed.some(row => !files.has(row.slice(3)))) throw conflict('The checkout changed during publication.')
    const final = await headAndBranch(root)
    if (final.head !== head || final.branch !== branch) throw conflict('The branch changed during publication.')
    await copyFile(temporaryIndex, indexLock)
    const args = ['commit-tree', tree, ...(head ? ['-p', head] : [])]
    const commit = await gitText(root, args, Buffer.from(message.trim() + '\n'))
    await git(root, ['update-ref', current.ref, commit, head || '0'.repeat(40)])
    committed = true
    await rename(indexLock, indexPath)
    indexLock = ''
    return commit
  } catch (error) {
    if (committed)
      throw new ServiceError(
        'The commit was created, but the Git index needs repair. Check the repository before retrying.',
        'CONFLICT',
        409,
      )
    const failed = await restoreOriginals(root, applied, files)
    if (failed.length)
      throw new ServiceError('Publication stopped. Some files changed again and need manual review.', 'CONFLICT', 409, {
        paths: failed.slice(0, 20),
      })
    if (error instanceof ServiceError) throw error
    throw new ServiceError(
      'Could not publish automation to this repository. Check Git identity and access, then retry.',
      'CONFLICT',
      409,
    )
  } finally {
    if (indexLock) await rm(indexLock, { force: true })
    for (const parent of created.toReversed()) await rmdir(parent).catch(() => {})
    await rm(directory, { recursive: true, force: true })
  }
}

/** Opens a native folder picker when available. The UI can always accept a typed path. */
export async function chooseLocalFolder(): Promise<string | null> {
  const options: Array<[string, string[]]> =
    process.platform === 'darwin'
      ? [['osascript', ['-e', 'POSIX path of (choose folder with prompt "Select a Git repository")']]]
      : process.platform === 'win32'
        ? [
            [
              'powershell.exe',
              [
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                'Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.FolderBrowserDialog; if ($dialog.ShowDialog() -eq "OK") { $dialog.SelectedPath }',
              ],
            ],
          ]
        : [
            ['zenity', ['--file-selection', '--directory', '--title=Select a Git repository']],
            ['kdialog', ['--getexistingdirectory']],
          ]
  for (const [command, args] of options) {
    try {
      const selected = (await run(command, args)).toString('utf8').trim()
      return selected ? await realpath(selected) : null
    } catch (error) {
      if (error instanceof CommandFailure && error.code === 1) return null
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new ServiceError('Folder selection is unavailable. Enter the repository path manually.', 'VALIDATION', 400)
    }
  }
  throw new ServiceError('Folder selection is unavailable. Enter the repository path manually.', 'VALIDATION', 400)
}

export async function localReviewBlob(root: string, sha: string) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw invalid('Invalid review object.')
  return (await git(root, ['cat-file', 'blob', sha])).toString('utf8')
}
