import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

import { playwrightManifestPath, playwrightRunnerPath } from '@/lib/project-export/playwright-project'
import { changedLines, splitLines, type DiffLine } from '@/lib/repository-collaboration/line-diff'
import { runGit } from '@/lib/repository-collaboration/git-runner'
import {
  reviewablePath,
  reviewableText,
  type ReviewFile,
  type ReviewSnapshot,
} from '@/lib/repository-collaboration/review-text'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { inspectLocalCheckout } from './github-setup'

const limits = { entries: 8000, bytes: 48_000, lines: 400, files: 24, patchBytes: 160_000, namedOmissions: 20 }
const regularMode = /^(?:100644|100755)$/
type Entry = { mode: string; object: string }
type Checkout = Extract<Awaited<ReturnType<typeof inspectLocalCheckout>>, { ok: true }>
type FileVersion = Entry & { bytes?: string }
type Candidate = { path: string; before?: Entry; after?: FileVersion; untracked?: boolean }
type DiffScope = 'staged' | 'working'

function entries(value: string, source: 'tree' | 'index') {
  const result = new Map<string, Entry>()
  const entry =
    source === 'tree'
      ? /(\d+) \w+ ([a-f0-9]{40})\t([^\0]+)\0/y
      : /(\d+) ([a-f0-9]{40}) 0\t([^\0]+)\0(?: {2}[^\n]*\n){4} {2}size: \d+\tflags: ([a-f0-9]+)\n/y
  let count = 0
  while (entry.lastIndex < value.length) {
    const match = entry.exec(value)
    if (!match || result.has(match[3]) || ++count > limits.entries) throw new Error('Unsupported Git index')
    // Git records intent-to-add paths in the index with an empty placeholder object.
    if (match[4] && (Number.parseInt(match[4], 16) & 0x20000000) !== 0) continue
    result.set(match[3], { mode: match[1], object: match[2] })
  }
  return result
}

function lstatIfPresent(path: string) {
  return lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
}

async function inspectParents(root: string, path: string) {
  const parts = path.split('/')
  for (let index = 1; index < parts.length; index++) {
    const info = await lstatIfPresent(join(root, ...parts.slice(0, index)))
    if (!info) return 'missing'
    if (!info.isDirectory()) return 'unsupported'
  }
  return 'present'
}

function safeFile(info: Stats) {
  return info.isFile() && info.nlink === 1 && info.size <= limits.bytes
}

function sameInode(left: Stats, right: Stats) {
  return left.dev === right.dev && left.ino === right.ino
}

async function boundedBytes(file: FileHandle) {
  const buffer = Buffer.alloc(limits.bytes + 1)
  let length = 0
  while (length < buffer.length) {
    const read = await file.read(buffer, length, buffer.length - length, length)
    if (read.bytesRead === 0) break
    length += read.bytesRead
  }
  return buffer.subarray(0, length)
}

async function fileStillMatches(path: string, before: Stats, after: Stats, length: number) {
  if (!safeFile(after) || after.size !== length || before.ctimeMs !== after.ctimeMs) return false
  const currentPath = await realpath(path)
  return currentPath === path && sameInode(await lstat(path), before)
}

async function readRegularFile(path: string, metadata: Stats) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await file.stat()
    if (!safeFile(before) || !sameInode(before, metadata)) return undefined
    const bytes = await boundedBytes(file)
    if (!(await fileStillMatches(path, before, await file.stat(), bytes.length))) return undefined
    return {
      bytes: bytes.toString('utf8'),
      mode: before.mode & 0o100 ? '100755' : '100644',
      object: createHash('sha1')
        .update('blob ' + bytes.length + '\0')
        .update(bytes)
        .digest('hex'),
    }
  } finally {
    await file.close()
  }
}

async function readWorktree(root: string, path: string) {
  const parents = await inspectParents(root, path)
  if (parents !== 'present') return parents === 'missing' ? null : undefined
  const absolute = join(root, path)
  const metadata = await lstatIfPresent(absolute)
  return metadata ? openWorktreeFile(absolute, metadata) : null
}

async function openWorktreeFile(absolute: string, metadata: Stats) {
  if (!safeFile(metadata) || (await realpath(absolute)) !== absolute) return undefined
  return readRegularFile(absolute, metadata)
}

function changedRanges(lines: DiffLine[]) {
  const ranges: { from: number; to: number }[] = []
  lines.forEach((line, index) => {
    if (line.kind === ' ') return
    const from = Math.max(0, index - 3)
    const to = Math.min(lines.length, index + 4)
    const previous = ranges.at(-1)
    if (previous && from <= previous.to) previous.to = to
    else ranges.push({ from, to })
  })
  return ranges
}

function hunkText(section: DiffLine[]) {
  const oldCount = section.filter(line => line.kind !== '+').length
  const newCount = section.filter(line => line.kind !== '-').length
  const header =
    '@@ -' +
    (section[0].a + Number(oldCount > 0)) +
    ',' +
    oldCount +
    ' +' +
    (section[0].b + Number(newCount > 0)) +
    ',' +
    newCount +
    ' @@'
  return [
    header,
    ...section.map(
      line =>
        line.kind +
        line.text.replace(/\r?\n$/, '') +
        (line.text.endsWith('\n') ? '' : '\n\\ No newline at end of file'),
    ),
  ].join('\n')
}

// A bounded LCS over complete lines gives compact hunks and preserves a missing final newline.
function hunks(before: string, after: string) {
  const old = splitLines(before)
  const next = splitLines(after)
  if (Math.max(old.length, next.length) > limits.lines) return null
  const lines = changedLines(old, next)
  return changedRanges(lines).map(({ from, to }) => hunkText(lines.slice(from, to)))
}

function same(left: Entry | undefined, right: Entry | undefined) {
  return left?.object === right?.object && left?.mode === right?.mode
}

async function preview(
  root: string,
  before: Entry | undefined,
  after: (Entry & { bytes?: string }) | undefined,
): Promise<string[] | null> {
  if ([before, after].some(item => item && !regularMode.test(item.mode))) return null
  const text = async (file: (Entry & { bytes?: string }) | undefined) => {
    if (!file) return ''
    if (file.bytes !== undefined) return file.bytes
    const { stdout } = await runGit(root, { kind: 'ci-review-blob', object: file.object })
    const bytes = Buffer.from(stdout)
    const object = createHash('sha1')
      .update('blob ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex')
    if (object !== file.object) throw new Error('Git blob did not match the index')
    return stdout
  }
  const [old, next] = await Promise.all([text(before), text(after)])
  if (!reviewableText(old, limits.bytes) || !reviewableText(next, limits.bytes)) return null
  return hunks(old, next)
}

function canPreview(path: string, entry?: Entry) {
  return reviewablePath(path) && (!entry || regularMode.test(entry.mode))
}

type ExportSourceObserver = (path: string, before?: Entry, after?: Entry | null) => void

async function workingCandidate(root: string, path: string, before: Entry | undefined, observe: ExportSourceObserver) {
  if (!canPreview(path, before)) return false
  const worktree = await readWorktree(root, path)
  if (worktree === undefined) return false
  observe(path, before, worktree)
  return same(before, worktree ?? undefined) ? null : { path, before, after: worktree ?? undefined }
}

function stagedCandidate(path: string, before?: Entry, after?: Entry) {
  if (same(before, after)) return null
  return canPreview(path, before) ? { path, before, after } : false
}

/**
 * New files that Git neither tracks nor ignores, including those marked with `git add --intent-to-add`, and every
 * path Git reports as changed. An unchanged file that cannot be previewed is then not counted as left out.
 */
async function readWorkingPaths(root: string, index: Map<string, Entry>) {
  const [others, { stdout }] = await Promise.all([
    runGit(root, { kind: 'ci-review-untracked' }),
    runGit(root, { kind: 'ci-review-worktree-status' }),
  ])
  const status = stdout.split('\0')
  const marked = status.filter(entry => entry.startsWith(' A ')).map(entry => entry.slice(3))
  const untracked = [...others.stdout.split('\0').filter(Boolean), ...marked].filter(path => !index.has(path))
  return { untracked, changed: new Set(status.map(entry => entry.slice(3))) }
}

async function untrackedCandidate(root: string, path: string) {
  const candidate = await workingCandidate(root, path, undefined, () => undefined)
  return candidate && { ...candidate, untracked: true }
}

async function reviewPaths(
  root: string,
  index: Map<string, Entry>,
  scope: DiffScope,
  head: string,
  observe: ExportSourceObserver,
) {
  if (scope === 'working') {
    const { untracked, changed } = await readWorkingPaths(root, index)
    const read = async (path: string) => {
      if (!index.has(path)) return untrackedCandidate(root, path)
      const candidate = await workingCandidate(root, path, index.get(path), observe)
      return candidate === false && !changed.has(path) ? null : candidate
    }
    return { names: [...index.keys(), ...untracked], read }
  }
  const base = entries((await runGit(root, { kind: 'ci-review-full-tree', commit: head })).stdout, 'tree')
  return {
    names: [...new Set([...base.keys(), ...index.keys()])],
    read: (path: string) => {
      const before = base.get(path)
      const after = index.get(path)
      observe(path, before, after)
      return stagedCandidate(path, before, after)
    },
  }
}

function fileState(file: Candidate) {
  if (file.untracked) return 'New, untracked'
  if (!file.before) return 'Added'
  return file.after ? 'Modified' : 'Deleted'
}

async function renderFile(root: string, file: Candidate, remaining: number) {
  const patch = await preview(root, file.before, file.after).catch(() => null)
  if (!patch) return null
  const patchBytes = patch.reduce((bytes, hunk) => bytes + Buffer.byteLength(hunk), 0)
  if (patchBytes > remaining) return null
  return { patchBytes, file: { path: file.path, state: fileState(file), hunks: patch } }
}

function objectIdentity(entry?: Entry) {
  return entry && { mode: entry.mode, object: entry.object }
}

async function collectFiles(root: string, paths: Awaited<ReturnType<typeof reviewPaths>>) {
  const files: ReviewFile[] = []
  const sources: (Entry | undefined)[][] = []
  const left: string[] = []
  let remaining = limits.patchBytes
  async function add(path: string, candidate: Candidate | false | null) {
    if (candidate === null) return
    if (candidate === false || files.length >= limits.files) {
      left.push(path)
      return
    }
    const preview = await renderFile(root, candidate, remaining)
    if (!preview) {
      left.push(path)
      return
    }
    files.push(preview.file)
    remaining -= preview.patchBytes
    sources.push([objectIdentity(candidate.before), objectIdentity(candidate.after)])
  }

  for (let offset = 0; offset < paths.names.length; offset += 16) {
    const names = paths.names.slice(offset, offset + 16)
    const batch = await Promise.all(names.map(path => paths.read(path)))
    for (const [index, candidate] of batch.entries()) await add(names[index], candidate)
  }
  // A name that could itself reveal something private is counted but not written out.
  const omittedPaths = left.filter(reviewablePath).slice(0, limits.namedOmissions)
  return { files, omitted: left.length, omittedPaths, sources }
}

async function readIndex(root: string) {
  return (await runGit(root, { kind: 'ci-review-index-flags' })).stdout
}

function observedObject(entry?: Entry | null) {
  return entry && regularMode.test(entry.mode) ? entry.object : undefined
}

function observeExportSources(enabled: boolean) {
  const objects = new Map<string, (string | undefined)[]>()
  function observe(path: string, before?: Entry, after?: Entry | null) {
    if (!enabled) return
    if (
      [playwrightManifestPath, playwrightRunnerPath].includes(path) ||
      /^appraise-playwright\/scenarios\/\d{3}\.cjs$/.test(path)
    )
      objects.set(path, [observedObject(before), observedObject(after)])
  }
  return { objects, observe }
}

async function scan(root: string, head: string, scope: DiffScope, forExport: boolean) {
  const indexBytes = await readIndex(root)
  const index = entries(indexBytes, 'index')
  const { objects, observe } = observeExportSources(forExport)
  const paths = await reviewPaths(root, index, scope, head, observe)
  const { sources, ...snapshot } = await collectFiles(root, paths)
  return {
    ...snapshot,
    indexBytes,
    observation: {
      objects,
      manifest: objects.get(playwrightManifestPath) ?? [],
      sources: sources.map(pair => pair.map(item => item?.object)),
    },
    seal: createHash('sha256')
      .update(JSON.stringify([[...index], sources]))
      .digest('hex'),
  }
}

async function ordinaryCheckout(path: string, checkout: Checkout) {
  const git = join(path, '.git')
  if (checkout.gitDir !== git || !(await lstat(git)).isDirectory()) return false
  const metadata = ['HEAD', 'index', 'config', 'objects'].map(name => join(git, name))
  const resolved = await Promise.all(
    metadata.map(entry => realpath(/* turbopackIgnore: true */ entry).catch(() => null)),
  )
  if (resolved.some((entry, index) => entry !== metadata[index])) return false
  return !(await lstatIfPresent(join(git, 'objects', 'info', 'alternates')))
}

function checkoutIdentity(checkout: Checkout) {
  return [checkout.stamp, checkout.head, checkout.branch, checkout.repository]
}

async function snapshotIsCurrent(path: string, initial: Checkout, expectedIndex: string) {
  const final = await inspectLocalCheckout(path)
  if (!final.ok || JSON.stringify(checkoutIdentity(final)) !== JSON.stringify(checkoutIdentity(initial))) return false
  return (await readIndex(path)) === expectedIndex
}

export type LocalExportObservation = {
  manifest: (string | undefined)[]
  sources: (string | undefined)[][]
  objects: ReadonlyMap<string, (string | undefined)[]>
}

async function readCheckoutReview(
  project: ActiveProjectContext,
  scope: DiffScope,
  forExport: boolean,
): Promise<{ snapshot: ReviewSnapshot; observation: LocalExportObservation } | null> {
  const path = project.kind === 'LOCAL_WORKSPACE' ? project.canonicalPath : null
  if (!path) return null
  try {
    const initial = await inspectLocalCheckout(path)
    if (!initial.ok || !initial.head) return null
    if (!(await ordinaryCheckout(path, initial))) return null
    const { indexBytes, seal, observation, ...snapshot } = await scan(path, initial.head, scope, forExport)
    if (!(await snapshotIsCurrent(path, initial, indexBytes))) return null
    const review: ReviewSnapshot = {
      ...snapshot,
      base: scope === 'staged' ? initial.head : 'Git index',
      head: initial.head,
      branch: initial.branch,
      revision: createHash('sha256')
        .update(
          JSON.stringify([
            project.id,
            project.canonicalIdentity,
            initial.stamp,
            initial.head,
            initial.branch,
            initial.repository,
            scope,
            seal,
            snapshot,
          ]),
        )
        .digest('hex'),
    }
    return { snapshot: review, observation }
  } catch {
    return null
  }
}

const unmergedStatus = /^(?:DD|AU|UD|UA|DU|AA|UU) /

/** Names of nonsensitive files in an unresolved Git conflict, which has no single working version to compare. */
export async function readConflictedPaths(project: ActiveProjectContext): Promise<string[]> {
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) return []
  try {
    const { stdout } = await runGit(project.canonicalPath, { kind: 'ci-review-worktree-status' })
    return stdout
      .split('\0')
      .filter(entry => unmergedStatus.test(entry))
      .map(entry => entry.slice(3))
      .filter(reviewablePath)
  } catch {
    return []
  }
}

export async function readLocalCodeReview(project: ActiveProjectContext, scope: DiffScope) {
  return (await readCheckoutReview(project, scope, false))?.snapshot ?? null
}

export function readLocalReviewWithExport(project: ActiveProjectContext, scope: DiffScope) {
  return readCheckoutReview(project, scope, true)
}
