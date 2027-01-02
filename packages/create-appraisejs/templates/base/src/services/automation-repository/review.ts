import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { stablePortableId } from '@/services/repository-collaboration/projection-helpers'
import { gitBlob } from './layout'
import type { ReviewFile, ReviewItem } from './types'

// Only read tracked blobs already matched to the publication receipt by planPublication.
// A failed comparison must never turn an update into an addition.
export async function comparisonFiles(
  changes: ReviewFile[],
  entries: Record<string, string>,
  read: (sha: string) => Promise<string>,
): Promise<ReviewFile[]> {
  const files = changes.map(file => ({ ...file }))
  const existing = files
    .filter(file => file.operation !== 'add')
    .sort((a, b) => Number(b.path.endsWith('appraise-project.json')) - Number(a.path.endsWith('appraise-project.json')))
  let bytes = 0
  for (let index = 0; index < existing.length && bytes < 6_000_000; index += 4) {
    await Promise.all(
      existing.slice(index, index + 4).map(async file => {
        const sha = entries[file.path]
        const before = await read(sha).catch(() => undefined)
        if (before === undefined || !reviewableText(before, 1_000_000) || gitBlob(before) !== sha) return
        bytes += Buffer.byteLength(before)
        if (bytes <= 6_000_000) file.before = before
      }),
    )
  }
  return files
}

type Definition = { portableId: string; kind: string; archived: boolean; payload: Record<string, unknown> }
type Scenario = {
  title: string
  source: string
  sourceHash: string
  testCaseId: string
  runtimeCollection?: { kind: string; reference: string }
}
function scenarios(text?: string | null): Scenario[] {
  return text ? JSON.parse(text).scenarios : []
}
const labels: Record<string, string> = {
  testCasePortableIds: 'Tests',
  modulePortableId: 'Module',
  tagPortableIds: 'Tags',
  parentPortableId: 'Parent',
  locatorGroupPortableId: 'Locator group',
  locatorPortableId: 'Locator',
  flowBlocks: 'Flow',
  value: 'Value',
  gherkinStep: 'Step',
  flowNodeIds: 'Steps',
}
const title = (r: Definition) => String(r.payload.title ?? r.payload.name ?? r.kind)
function fieldsFor(
  before: Definition | undefined,
  after: Definition | undefined,
  oldNames: Map<string, string>,
  names: Map<string, string>,
) {
  const fields: ReviewItem['fields'] = []
  function compare(label: string, a: unknown, b: unknown) {
    if (JSON.stringify(a) === JSON.stringify(b)) return
    if (Array.isArray(a) || Array.isArray(b)) {
      const left = Array.isArray(a) ? a : [],
        right = Array.isArray(b) ? b : []
      for (let index = 0; index < Math.max(left.length, right.length); index++) {
        const key = label === 'Steps' ? 'Step' : label === 'Tests' ? 'Test' : label
        compare(key + ' ' + (index + 1), left[index], right[index])
      }
      return
    }
    if ((a && typeof a === 'object') || (b && typeof b === 'object')) {
      const left = (a ?? {}) as Record<string, unknown>,
        right = (b ?? {}) as Record<string, unknown>
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (['portableId', 'flowNodeId', 'icon'].includes(key)) continue
        if (key === 'order' && (left.order === undefined || right.order === undefined)) continue
        if (
          key === 'invocation' &&
          ('gherkinStep' in left || 'gherkinStep' in right) &&
          left.gherkinStep !== right.gherkinStep
        )
          continue
        if (key === 'label' && left.label === left.gherkinStep && right.label === right.gherkinStep) continue
        const name =
          labels[key] ?? (key[0] ?? '').toUpperCase() + key.slice(1).replace(/[A-Z]/g, c => ' ' + c.toLowerCase())
        compare(key === 'gherkinStep' ? label : [label, name].filter(Boolean).join(' · '), left[key], right[key])
      }
      return
    }
    const display = (x: unknown, lookup: Map<string, string>) => (x == null ? '' : (lookup.get(String(x)) ?? String(x)))
    const from = display(a, oldNames),
      to = display(b, names)
    if (!from && !to) return
    fields.push({ label, before: from, after: to })
  }
  compare('', before?.payload, after?.payload)
  if (before?.archived || after?.archived) compare('Archived', before?.archived, after?.archived)
  return fields
}
function mode(s?: Scenario) {
  if (!s) return ''
  return s.runtimeCollection
    ? 'Live ' + s.runtimeCollection.kind + ' · ' + s.runtimeCollection.reference
    : 'Saved examples'
}
function byKind(a: ReviewItem, b: ReviewItem) {
  return Number(b.kind === 'test-case') - Number(a.kind === 'test-case') || a.kind.localeCompare(b.kind)
}
export function describePublication(
  projectId: string,
  directory: string,
  files: ReviewFile[],
  generated: Map<string, string>,
) {
  if (!files.length) return []
  const prefix = directory ? directory + '/' : ''
  const definitions = prefix + 'appraise/definitions/'
  const isRecord = (path: string) =>
    path.startsWith(prefix + 'appraise/understandings/') ||
    (path.startsWith(definitions) && path !== definitions + 'manifest.json')
  const manifest = prefix + 'appraise-project.json'
  const byPath = new Map(files.map(file => [file.path, file]))
  const items = new Map<string, ReviewItem>()
  const names = new Map<string, string>()
  for (const [path, text] of generated)
    if (isRecord(path)) {
      const record: Definition = JSON.parse(text)
      names.set(record.portableId, title(record))
    }
  const oldNames = new Map(names)
  const records = files
    .filter(file => isRecord(file.path))
    .map(file => {
      const before: Definition | undefined = file.before ? JSON.parse(file.before) : undefined
      const after: Definition | undefined = file.content ? JSON.parse(file.content) : undefined
      if (before) oldNames.set(before.portableId, title(before))
      return { before, after, file }
    })
  for (const { before, after, file } of records) {
    const r = after ?? before
    const id = r?.portableId ?? file.path
    const kind = r?.kind ?? file.path.slice(definitions.length).split('/')[0].replace(/s$/, '')
    const fields =
      file.operation !== 'add' && !before
        ? [{ label: 'File', before: 'Unavailable', after: after ? title(after) : '' }]
        : fieldsFor(before, after, oldNames, names)
    items.set(id, {
      id,
      kind,
      operation: file.operation,
      title: r ? title(r) : file.path.split('/').pop()!,
      fields,
      paths: [file.path],
    })
  }
  const manifestFile = byPath.get(manifest)
  if (!manifestFile) return [...items.values()].sort(byKind)
  const old = new Map(scenarios(manifestFile.before).map(s => [s.testCaseId, s]))
  const current = new Map(scenarios(manifestFile.content).map(s => [s.testCaseId, s]))
  const unknown = manifestFile.operation === 'update' && !manifestFile.before
  for (const key of new Set([...current.keys(), ...old.keys()])) {
    const now = current.get(key),
      prior = old.get(key)
    const scenario = now ?? prior!
    const id = stablePortableId(projectId, 'test-case', key)
    const saved = items.get(id)
    const path = prefix + scenario.source
    const source = byPath.get(path)
    if (unknown && !source) continue
    if (now?.sourceHash === prior?.sourceHash && now?.title === prior?.title) continue
    const operation = saved?.operation ?? (unknown ? 'update' : !prior ? 'add' : !now ? 'remove' : 'update')
    const fields = saved?.fields ?? []
    if (mode(prior) !== mode(now))
      fields.push({ label: 'Test data', before: unknown ? 'Unavailable' : mode(prior), after: mode(now) })
    if (!saved && prior && now && prior.title !== now.title)
      fields.push({ label: 'Title', before: prior.title, after: now.title })
    if (!fields.length)
      fields.push({ label: 'Playwright', before: prior ? 'Published code' : '', after: now ? 'Revised code' : '' })
    items.set(id, {
      id,
      kind: 'test-case',
      title: saved?.title ?? scenario.title,
      operation,
      fields,
      paths: [source ? path : manifest, ...(saved?.paths ?? [])],
    })
  }
  return [...items.values()].sort(byKind)
}
