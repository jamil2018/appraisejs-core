import { realpath } from 'node:fs/promises'
import { runGit } from '@/lib/repository-collaboration/git-runner'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { analyzeChanges, type SourceImpact, type Revision, type SourceCache } from './source-impact'
import { safePath, words } from './source-terms'
export { words } from './source-terms'
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const maxCommits = 1024
const maxChanges = 8192
export type RepositoryChange = { path: string; kind: string; commit: string; terms: string[]; impact?: SourceImpact }
export type RepositorySignal = {
  head: string
  baseline: string
  estimated: boolean
  added: Set<string>
  removed: Set<string>
  changed: Set<string>
  changes: RepositoryChange[]
  summary: string
}

const empty = (summary: string): RepositorySignal => ({
  head: '',
  baseline: '',
  estimated: false,
  added: new Set(),
  removed: new Set(),
  changed: new Set(),
  changes: [],
  summary,
})

async function verifiedRoot(root: string | null): Promise<string | null> {
  if (!root || (await realpath(root).catch(() => null)) !== root) return null
  const actual = (await runGit(root, { kind: 'ci-review-root' })).stdout.trim()
  return actual === root ? root : null
}

/** Capture only the local HEAD identity. The caller records this with the run at launch. */
export async function repositoryHead(root: string | null): Promise<string | null> {
  try {
    const trusted = await verifiedRoot(root)
    if (!trusted) return null
    const head = (await runGit(trusted, { kind: 'ci-review-head' })).stdout.trim()
    return oid.test(head) ? head : null
  } catch {
    return null
  }
}

async function resolveBaseline(
  trusted: string,
  baseline: { commit: string | null; startedAt: Date },
  pinnedHead: string,
) {
  let base = baseline.commit
  let estimated = false
  if (base && !oid.test(base)) return { error: 'The saved test revision is invalid.' } as const
  if (!base) {
    if (!Number.isFinite(baseline.startedAt?.getTime()))
      return { error: 'The saved test has no usable timestamp or revision.' } as const
    base = (
      await runGit(trusted, { kind: 'ci-review-before', head: pinnedHead, iso: baseline.startedAt.toISOString() })
    ).stdout.trim()
    estimated = true
    if (!oid.test(base))
      return { error: 'No local ancestor predates the saved test. Its repository baseline is unknown.' } as const
  }
  const ancestor = await runGit(trusted, { kind: 'ci-review-ancestor', older: base, newer: pinnedHead }).catch(
    () => null,
  )
  if (!ancestor || ancestor.exitCode !== 0)
    return { error: 'The saved test revision is not an ancestor of this repository revision.' } as const
  return { base, estimated } as const
}

type Cursor = { fields: string[]; index: number }

function parseEdit(cursor: Cursor, commit: string, terms: string[]) {
  const meta = /^\n?:(\d{6}) (\d{6}) ([a-f0-9]+) ([a-f0-9]+) ([AMDT])$/.exec(cursor.fields[cursor.index++])
  const path = cursor.fields[cursor.index++]
  if (!meta || !oid.test(meta[3]) || !oid.test(meta[4]) || !path)
    return { error: 'Invalid repository change metadata.' } as const
  if (!safePath(path)) return { excluded: true } as const
  const change: RepositoryChange = { commit, path, kind: meta[5], terms }
  return {
    change,
    edit: {
      change,
      before: /^100(644|755)$/.test(meta[1]) ? meta[3] : null,
      after: /^100(644|755)$/.test(meta[2]) ? meta[4] : null,
    },
  }
}

function readHeader(cursor: Cursor) {
  const { fields } = cursor
  if (fields[cursor.index++] !== '' || !oid.test(fields[cursor.index]) || cursor.index + 2 >= fields.length)
    return { error: 'Invalid Git history.' } as const
  const commit = fields[cursor.index++]
  const parent = fields[cursor.index++].split(' ')[0]
  if (parent && !oid.test(parent)) return { error: 'Invalid parent revision.' } as const
  const subject = fields[cursor.index++]
  const terms = reviewableText(subject, 1024) ? [...words(subject.slice(0, 256))].slice(0, 24) : []
  const revision: Revision = { commit, parent, edits: [] }
  return { revision, terms }
}

function parseRevision(cursor: Cursor, changes: RepositoryChange[]) {
  const header = readHeader(cursor)
  if (header.error !== undefined) return header
  const { revision, terms } = header
  const { fields } = cursor
  let excluded = 0
  while (cursor.index < fields.length && fields[cursor.index] !== '') {
    const edit = parseEdit(cursor, revision.commit, terms)
    if (edit.error !== undefined) return { error: edit.error } as const
    if (edit.excluded) excluded++
    else {
      changes.push(edit.change)
      revision.edits.push(edit.edit)
    }
    if (changes.length > maxChanges)
      return { error: 'Repository changes exceed the bounded comparison. Results are unavailable.' } as const
  }
  return { revision, excluded }
}

function parseHistory(history: string) {
  const fields = history ? history.split('\0') : []
  if (fields.at(-1) === '') fields.pop()
  const revisions: Revision[] = []
  const changes: RepositoryChange[] = []
  const cursor = { fields, index: 0 }
  let excluded = 0
  while (cursor.index < fields.length) {
    const parsed = parseRevision(cursor, changes)
    if (parsed.error !== undefined) return { error: parsed.error } as const
    revisions.push(parsed.revision)
    excluded += parsed.excluded
    if (revisions.length > maxCommits)
      return { error: 'Repository history exceeds the bounded comparison. Results are unavailable.' } as const
  }
  return { revisions, changes, excluded } as const
}

async function checkedRoot(root: string | null, pinnedHead: string) {
  const trusted = await verifiedRoot(root)
  if (!trusted) return { error: 'The registered project is not a local Git root.' } as const
  if ((await runGit(trusted, { kind: 'ci-review-shallow' })).stdout.trim() !== 'false')
    return { error: 'This shallow checkout may omit history. A complete local repository is needed.' } as const
  const current = await repositoryHead(trusted)
  if (!current) return { error: 'The repository changed while checking its history.' } as const
  const pinned = await runGit(trusted, { kind: 'ci-review-ancestor', older: pinnedHead, newer: current }).catch(
    () => null,
  )
  if (!pinned || pinned.exitCode !== 0) return { error: 'The repository changed while checking its history.' } as const
  return { trusted } as const
}

function changeTerms(changes: RepositoryChange[]) {
  const added = new Set<string>(),
    removed = new Set<string>(),
    changed = new Set<string>()
  for (const change of changes)
    for (const word of new Set([...words(change.path), ...change.terms]))
      (change.kind === 'A' ? added : change.kind === 'D' ? removed : changed).add(word)
  for (const change of changes) for (const term of change.impact?.evidence.keys() ?? []) changed.add(term)
  return { added, removed, changed }
}

function historySummary(revisions: Revision[], base: string, pinnedHead: string, estimated: boolean, excluded: number) {
  const summary = revisions.length
    ? `Compared ${revisions.length} local commit${revisions.length === 1 ? '' : 's'} since ${base.slice(0, 8)}${estimated ? ' (estimated from the test time)' : ' (recorded at test launch)'} through ${pinnedHead.slice(0, 8)}. Includes merged branches and intermediate changes.`
    : `No local commits followed test revision ${base.slice(0, 8)}${estimated ? ' (estimated from the test time)' : ''}.`
  return summary + (excluded ? ` Excluded ${excluded} paths outside the reviewable tracked source.` : '')
}

async function compareHistory(
  trusted: string,
  base: string,
  pinnedHead: string,
  estimated: boolean,
  cache?: SourceCache,
): Promise<RepositorySignal> {
  const history = (await runGit(trusted, { kind: 'ci-review-history', base, head: pinnedHead, limit: maxCommits + 1 }))
    .stdout
  const parsed = parseHistory(history)
  if (parsed.error !== undefined) return empty(parsed.error)
  const { revisions, changes, excluded } = parsed
  changes.reverse()
  const analysis = changes.length
    ? await analyzeChanges(trusted, revisions.reverse(), cache).catch(
        () => 'Code analysis unavailable. Showing metadata only.',
      )
    : ''
  const { added, removed, changed } = changeTerms(changes)
  const summary = historySummary(revisions, base, pinnedHead, estimated, excluded)
  return {
    head: pinnedHead,
    baseline: base,
    estimated,
    added,
    removed,
    changed,
    changes,
    summary: [summary, analysis].filter(Boolean).join(' '),
  }
}

/** Compare every reachable commit since the last tested revision, including merged branch commits. */
export async function repositorySignals(
  root: string | null,
  baseline: { commit: string | null; startedAt: Date } | null,
  pinnedHead: string | null,
  cache?: SourceCache,
): Promise<RepositorySignal> {
  if (!baseline) return empty('No saved test run establishes a repository baseline.')
  if (!pinnedHead || !oid.test(pinnedHead)) return empty('No registered local repository revision is available.')
  try {
    const rootCheck = await checkedRoot(root, pinnedHead)
    if (rootCheck.error !== undefined) return empty(rootCheck.error)
    const { trusted } = rootCheck
    const resolved = await resolveBaseline(trusted, baseline, pinnedHead)
    if (resolved.error !== undefined) return empty(resolved.error)
    const { base, estimated } = resolved
    return await compareHistory(trusted, base, pinnedHead, estimated, cache)
  } catch {
    return empty('Local Git history could not be verified for this test.')
  }
}
