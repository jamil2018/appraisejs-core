import { posix } from 'node:path'
import { setImmediate as yieldToServer } from 'node:timers/promises'
import { readSourceBlobs, runGit } from '@/lib/repository-collaboration/git-runner'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { splitLines, changedLines } from '@/lib/repository-collaboration/line-diff'
import { indexSource, resolveSource, type SourceIndex } from './source-index'
import { words, safePath } from './source-terms'
import type { RepositoryChange } from './repository-signals'

type Edit = { change: RepositoryChange; before: string | null; after: string | null }
export type Revision = { commit: string; parent: string; edits: Edit[] }
type Evidence = { via: 'diff' | 'dependency'; chain: string[]; side: 'before' | 'after'; line: number }
export type SourceImpact = { added: number; removed: number; evidence: Map<string, Evidence> }
type Tree = Map<string, string>
const config = /(?:^|\/)(?:ts|js)config\.json$/
const asset = /\.(?:css|scss|less|json)$/i
const code = /\.[cm]?[jt]sx?$/i
const eligible = (path: string) =>
  safePath(path) &&
  (asset.test(path) || code.test(path)) &&
  !/(?:^|\/)(?:package-lock|credentials?|secrets?|tokens?|service[-_]?account|auth|private[-_]?key|env)[^/]*\.json$/i.test(
    path,
  ) &&
  !/\.(?:min|generated|bundle)\.[jt]s$/i.test(path)
const common = new Set(
  'ts tsx js jsx const return import export default function let var async await class new true false null undefined props children react components component lib common shared utils helper create update value get set data use button click open enter text input field select visible display name user can has any string number boolean type interface div span fragment html style className render form'
    .toLowerCase()
    .split(' '),
)
const keywords = (text: string) => [...words(text)].filter(t => !common.has(t) && t.length > 2 && !/^\d+$/.test(t))

async function readTree(root: string, commit: string) {
  const tree: Tree = new Map()
  if (!commit) return tree
  const raw = (await runGit(root, { kind: 'ci-review-full-tree', commit })).stdout
  for (const entry of raw.split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/u.exec(entry)
    if (match && eligible(match[2])) tree.set(match[2], match[1])
  }
  return tree
}

function reverseGraph(
  tree: Tree,
  source: (path: string, id: string) => SourceIndex | undefined,
  text: Map<string, string>,
  gap: () => void,
) {
  const files = new Set(tree.keys())
  function nearestConfig(path: string) {
    let dir = posix.dirname(path)
    for (;;) {
      const id = tree.get(posix.join(dir, 'tsconfig.json')) ?? tree.get(posix.join(dir, 'jsconfig.json'))
      if (id || dir === '.') return { dir, configText: id ? text.get(id) : undefined }
      dir = posix.dirname(dir)
    }
  }
  const incoming = new Map<string, string[]>()
  const labels = new Map<string, string[]>()
  for (const [path, id] of tree) {
    if (!code.test(path)) continue
    const index = source(path, id)
    if (!index) continue
    const { dir, configText } = nearestConfig(path)
    labels.set(path, keywords([path, ...index.anchors].join(' ')))
    for (const specifier of index.imports) {
      const target = resolveSource(path, specifier, files, configText, dir)
      if (!target) {
        if (/^(?:\.|@\/|~\/)/.test(specifier)) gap()
        continue
      }
      const consumers = incoming.get(target) ?? []
      consumers.push(path)
      incoming.set(target, consumers)
    }
  }
  return { incoming, labels }
}

function trace(
  graph: ReturnType<typeof reverseGraph>,
  path: string,
  evidence: Map<string, Evidence>,
  side: Evidence['side'],
  line: number,
  gap: () => void,
) {
  const queue = [[path]]
  const seen = new Set([path])
  for (let i = 0; i < queue.length; i++) {
    const chain = queue[i]
    for (const consumer of graph.incoming.get(chain[0]) ?? []) {
      if (seen.has(consumer)) continue
      if (seen.size >= 1000 || chain.length >= 32) {
        gap()
        return
      }
      seen.add(consumer)
      const route = [consumer, ...chain]
      queue.push(route)
      markDependencies(graph.labels.get(consumer) ?? [], evidence, route, side, line)
    }
  }
}

function markDependencies(
  labels: string[],
  evidence: Map<string, Evidence>,
  route: string[],
  side: Evidence['side'],
  line: number,
) {
  for (const key of labels) {
    const prior = evidence.get(key)
    if (!prior || prior.chain.length > route.length) evidence.set(key, { via: 'dependency', chain: route, side, line })
  }
}

// Replay each commit against its actual first parent. A branch forked before
// the test can have a different starting tree. Never combine edges across trees.
export type SourceCache = Map<string, SourceIndex>
type SourceLookup = (path: string, id: string) => SourceIndex | undefined
type GraphLookup = (tree: Tree) => ReturnType<typeof reverseGraph> | undefined

function diffForEdit(edit: Edit, old: Tree, text: Map<string, string>, budget: { remaining: number }, gap: () => void) {
  if (!validEdit(edit, old)) {
    gap()
    return
  }
  const a = edit.before ? text.get(edit.before) : ''
  const b = edit.after ? text.get(edit.after) : ''
  if (a === undefined || b === undefined) {
    gap()
    return
  }
  const left = splitLines(a)
  const right = splitLines(b)
  const start = trimUnchanged(left, right)
  const cost = (left.length - start) * (right.length - start)
  if (cost > budget.remaining || Math.max(left.length, right.length) > 10000) {
    gap()
    return
  }
  budget.remaining -= cost
  return { lines: changedLines(left.slice(start), right.slice(start)).filter(l => l.kind !== ' '), start }
}

function validEdit(edit: Edit, old: Tree) {
  const { path } = edit.change
  return (
    eligible(path) && !config.test(path) && (old.get(path) ?? null) === edit.before && !!(edit.before || edit.after)
  )
}

function trimUnchanged(left: string[], right: string[]) {
  let start = 0
  while (start < left.length && left[start] === right[start]) start++
  while (left.length > start && right.length > start && left.at(-1) === right.at(-1)) {
    left.pop()
    right.pop()
  }
  return start
}

function addEditEvidence(
  edit: Edit,
  diff: NonNullable<ReturnType<typeof diffForEdit>>,
  old: Tree,
  next: Tree,
  source: SourceLookup,
  graph: GraphLookup,
  gap: () => void,
) {
  const evidence = new Map<string, Evidence>()
  const added = diff.lines.filter(l => l.kind === '+').length
  edit.change.impact = { added, removed: diff.lines.length - added, evidence }
  if (!diff.lines.length) return
  for (const side of ['before', 'after'] as const)
    addSideEvidence(edit, diff, old, next, source, graph, gap, evidence, side)
}

function addSideEvidence(
  edit: Edit,
  diff: NonNullable<ReturnType<typeof diffForEdit>>,
  old: Tree,
  next: Tree,
  source: SourceLookup,
  graph: GraphLookup,
  gap: () => void,
  evidence: Map<string, Evidence>,
  side: Evidence['side'],
) {
  const id = side === 'before' ? edit.before : edit.after
  if (!id) return
  const index = code.test(edit.change.path) ? source(edit.change.path, id) : undefined
  const modified = diff.lines.filter(l => l.kind === (side === 'before' ? '-' : '+'))
  const numbers = modified.map(l => diff.start + 1 + (side === 'before' ? l.a : l.b))
  recordDirect(edit.change.path, side, evidence, modified, numbers, index)
  const current = graph(side === 'before' ? old : next)
  if (current) trace(current, edit.change.path, evidence, side, numbers[0] ?? 0, gap)
}

function recordDirect(
  path: string,
  side: Evidence['side'],
  evidence: Map<string, Evidence>,
  modified: NonNullable<ReturnType<typeof diffForEdit>>['lines'],
  numbers: number[],
  index: SourceIndex | undefined,
) {
  const direct = (value: string, line: number) => {
    for (const key of keywords(value)) evidence.set(key, { via: 'diff', chain: [path], side, line })
  }
  modified.forEach((l, i) => direct(l.text, numbers[i]))
  for (const symbol of index?.symbols ?? []) {
    const line = numbers.find(n => symbol.start <= n && n <= symbol.end)
    if (line) direct(symbol.name, line)
  }
}

function collectEditedPaths(revisions: Revision[], gap: () => void) {
  const paths = new Map<string, string>()
  for (const { edits } of revisions)
    for (const { change, before, after } of edits) {
      if (!eligible(change.path)) {
        gap()
        continue
      }
      if (before) paths.set(before, change.path)
      if (after) paths.set(after, change.path)
    }
  return paths
}

async function loadRevisionSources(root: string, revisions: Revision[], gap: () => void) {
  const trees = new Map<string, Tree>()
  const commits = new Set(revisions.map(r => r.commit))
  const forks = new Set(revisions.map(r => r.parent).filter(p => !commits.has(p)))
  const paths = collectEditedPaths(revisions, gap)
  if (!paths.size) return
  if (forks.size > 32) throw Error('Too many source trees')
  for (const fork of forks) {
    const tree = await readTree(root, fork)
    trees.set(fork, tree)
    for (const [path, id] of tree) paths.set(id, path)
  }
  if (paths.size > 5000) gap()
  const text = await readSourceBlobs(root, [...paths.keys()].slice(0, 5000))
  for (const [id, data] of text) if (!reviewableText(data, 196608)) text.delete(id)
  if (text.size !== paths.size) gap()
  return { trees, paths, text }
}

function cachedSource(text: Map<string, string>, cache: SourceCache, gap: () => void): SourceLookup {
  return (path, id) => {
    const data = text.get(id)
    if (data === undefined) return
    const key = path.slice(path.lastIndexOf('.')) + id
    if (!cache.has(key)) cache.set(key, indexSource(path, data))
    const parsed = cache.get(key)
    if (parsed?.partial) gap()
    return parsed
  }
}

async function parseSources(text: Map<string, string>, paths: Map<string, string>, source: SourceLookup) {
  let lastYield = Date.now()
  for (const [id, data] of text) {
    if (Date.now() - lastYield > 25) {
      await yieldToServer()
      lastYield = Date.now()
    }
    if (!data.length) continue
    const path = paths.get(id)
    if (path && code.test(path)) source(path, id)
  }
  return lastYield
}

function cachedGraph(source: SourceLookup, text: Map<string, string>, gap: () => void): GraphLookup {
  const graphs = new WeakMap<Tree, ReturnType<typeof reverseGraph>>()
  let budget = 500000
  return tree => {
    if (!graphs.has(tree)) {
      budget -= tree.size
      if (budget < 0) {
        gap()
        return
      }
      graphs.set(tree, reverseGraph(tree, source, text, gap))
    }
    return graphs.get(tree)!
  }
}

function advanceTree(
  parent: string,
  commit: string,
  edits: Edit[],
  trees: Map<string, Tree>,
  remaining: Map<string, number>,
  old: Tree,
) {
  const next = new Map(old)
  for (const {
    change: { path },
    after,
  } of edits)
    if (eligible(path)) {
      if (after) next.set(path, after)
      else next.delete(path)
    }
  if (remaining.has(commit)) trees.set(commit, next)
  remaining.set(parent, remaining.get(parent)! - 1)
  if (!remaining.get(parent)) trees.delete(parent)
  return next
}

async function analyzeRevisions(
  revisions: Revision[],
  trees: Map<string, Tree>,
  remaining: Map<string, number>,
  text: Map<string, string>,
  source: SourceLookup,
  graph: GraphLookup,
  gap: () => void,
  lastYield: { value: number },
  diffBudget: { remaining: number },
) {
  let analyzed = 0
  for (const { parent, commit, edits } of revisions) {
    if (Date.now() - lastYield.value > 25) {
      await yieldToServer()
      lastYield.value = Date.now()
    }
    const old = trees.get(parent)!
    const next = advanceTree(parent, commit, edits, trees, remaining, old)
    for (const edit of edits) {
      const diff = diffForEdit(edit, old, text, diffBudget, gap)
      if (!diff) continue
      addEditEvidence(edit, diff, old, next, source, graph, gap)
      analyzed++
    }
  }
  return analyzed
}

export async function analyzeChanges(root: string, revisions: Revision[], cache: SourceCache = new Map()) {
  let incomplete = false
  const gap = () => {
    incomplete = true
  }
  const loaded = await loadRevisionSources(root, revisions, gap)
  if (!loaded) return 'No supported source changes to trace.'
  const { trees, paths, text } = loaded
  const source = cachedSource(text, cache, gap)
  // Yield during large parses so Chat and Journey can keep streaming progress.
  const lastYield = await parseSources(text, paths, source)
  const remaining = new Map<string, number>()
  for (const { parent } of revisions) remaining.set(parent, (remaining.get(parent) ?? 0) + 1)
  const diffBudget = { remaining: 24_000_000 }
  const graph = cachedGraph(source, text, gap)
  const analyzed = await analyzeRevisions(
    revisions,
    trees,
    remaining,
    text,
    source,
    graph,
    gap,
    { value: lastYield },
    diffBudget,
  )
  return (
    'Analyzed ' +
    analyzed +
    ' source diff' +
    (analyzed === 1 ? '' : 's') +
    ' and traced static imports.' +
    (incomplete ? ' Partial analysis. Some files or imports could not be traced.' : '')
  )
}
