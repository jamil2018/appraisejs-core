import { collaborationHash } from './canonical'
import type { CollaborationRecord } from './contracts'
import { recordKey } from './graph'

export type SharedChangeKind = 'added' | 'changed' | 'archived' | 'removed'
export interface SharedChange {
  recordKey: string
  kind: SharedChangeKind
  /** For example: test "Order of $50 ships free". */
  label: string
}
export interface SharedField {
  label: string
  value: string
}

const kindLabels: Record<CollaborationRecord['kind'], string> = {
  module: 'module',
  'test-suite': 'suite',
  'test-case': 'test',
  template: 'template',
  'locator-group': 'locator group',
  locator: 'locator',
  tag: 'tag',
  'environment-reference': 'environment',
  'journey-reuse-asset': 'Journey asset',
}

export function sharedRecordName(record: CollaborationRecord): string {
  return record.kind === 'test-case' || record.kind === 'journey-reuse-asset'
    ? record.payload.title
    : record.payload.name
}

export function sharedRecordLabel(record: CollaborationRecord): string {
  return `${kindLabels[record.kind]} "${sharedRecordName(record).replace(/\s+/g, ' ').trim()}"`
}

function byKey(records: CollaborationRecord[]) {
  return new Map(records.map(record => [recordKey(record), record]))
}

/** What a reader of the shared branch would see change, in plain names. */
export function sharedChanges(before: CollaborationRecord[], after: CollaborationRecord[]): SharedChange[] {
  const previous = byKey(before)
  const next = byKey(after)
  const changes: SharedChange[] = []
  for (const [key, record] of next) {
    const old = previous.get(key)
    if (old && collaborationHash(old) === collaborationHash(record)) continue
    const kind = record.archived ? 'archived' : old && !old.archived ? 'changed' : 'added'
    changes.push({ recordKey: key, kind, label: sharedRecordLabel(record) })
  }
  for (const [key, record] of previous) {
    if (!next.has(key)) changes.push({ recordKey: key, kind: 'removed', label: sharedRecordLabel(record) })
  }
  return changes
}

const maximumListedChanges = 20

export function sharedCommitMessage(subject: string, changes: SharedChange[], trailers: string[]): string {
  const listed = changes.slice(0, maximumListedChanges).map(change => `- ${change.kind} ${change.label.slice(0, 200)}`)
  const more = changes.length - listed.length
  return [subject, [...listed, ...(more > 0 ? [`- and ${more} more`] : [])].join('\n'), trailers.join('\n')]
    .filter(Boolean)
    .join('\n\n')
}

type NameLookup = (kind: CollaborationRecord['kind'], portableId: string) => string

/** Resolves ids to names from the given records; earlier lists win, so pass the reviewed side first. */
export function sharedNameLookup(...lists: CollaborationRecord[][]): NameLookup {
  const names = new Map<string, string>()
  for (const record of lists.flat()) {
    const key = recordKey(record)
    if (!names.has(key)) names.set(key, sharedRecordName(record))
  }
  return (kind, portableId) => names.get(`${kind}:${portableId}`) ?? portableId
}

const locatorId = /locator_[0-9a-f-]{36}/g

function stepLines(steps: Extract<CollaborationRecord, { kind: 'test-case' }>['payload']['steps'], name: NameLookup) {
  return [...steps]
    .sort((left, right) => left.order - right.order)
    .map((step, index) => `${index + 1}. ${step.gherkinStep.replace(locatorId, id => `"${name('locator', id)}"`)}`)
    .join('\n')
}

const names = (kind: CollaborationRecord['kind'], ids: string[], name: NameLookup) =>
  ids
    .map(id => name(kind, id))
    .sort((left, right) => left.localeCompare(right))
    .join('\n')

/** The authored content of one record as labelled text, for comparing versions side by side. */
export function describeSharedRecord(record: CollaborationRecord, name: NameLookup): SharedField[] {
  const fields = describePayload(record, name)
  return record.archived ? [{ label: 'Status', value: 'Archived' }, ...fields] : fields
}

type Kind = CollaborationRecord['kind']
type PayloadOf<K extends Kind> = Extract<CollaborationRecord, { kind: K }>['payload']

const payloadFields: { [K in Kind]: (payload: PayloadOf<K>, name: NameLookup) => SharedField[] } = {
  module: (payload, name) => [
    { label: 'Name', value: payload.name },
    { label: 'Parent module', value: payload.parentPortableId ? name('module', payload.parentPortableId) : '' },
  ],
  'test-suite': (payload, name) => [
    { label: 'Name', value: payload.name },
    { label: 'Description', value: payload.description ?? '' },
    { label: 'Module', value: name('module', payload.modulePortableId) },
    { label: 'Tests', value: names('test-case', payload.testCasePortableIds, name) },
    { label: 'Tags', value: names('tag', payload.tagPortableIds, name) },
  ],
  'test-case': (payload, name) => [
    { label: 'Title', value: payload.title },
    { label: 'Description', value: payload.description },
    { label: 'Steps', value: stepLines(payload.steps, name) },
    { label: 'Tags', value: names('tag', payload.tagPortableIds, name) },
  ],
  template: (payload, name) => [
    { label: 'Name', value: payload.name },
    { label: 'Description', value: payload.description ?? '' },
    { label: 'Steps', value: stepLines(payload.steps, name) },
  ],
  'locator-group': (payload, name) => [
    { label: 'Name', value: payload.name },
    { label: 'Route', value: payload.route },
    { label: 'Module', value: name('module', payload.modulePortableId) },
  ],
  locator: (payload, name) => [
    { label: 'Name', value: payload.name },
    { label: 'Selector', value: payload.value },
    { label: 'Group', value: name('locator-group', payload.locatorGroupPortableId) },
  ],
  tag: payload => [
    { label: 'Name', value: payload.name },
    { label: 'Expression', value: payload.expression },
  ],
  'environment-reference': payload => [{ label: 'Name', value: payload.name }],
  'journey-reuse-asset': payload => [{ label: 'Title', value: payload.title }],
}

function describePayload<K extends Kind>(record: { kind: K; payload: PayloadOf<K> }, name: NameLookup): SharedField[] {
  return payloadFields[record.kind](record.payload, name)
}

/** Active tests whose behaviour the given changes can affect: the tests themselves and users of a changed locator. */
export function testsAffectedBy(changes: SharedChange[], records: CollaborationRecord[]): CollaborationRecord[] {
  const changed = new Set(changes.map(change => change.recordKey))
  const changedLocators = new Set(
    records.flatMap(record =>
      record.kind === 'locator' &&
      (changed.has(recordKey(record)) || changed.has(`locator-group:${record.payload.locatorGroupPortableId}`))
        ? [record.portableId]
        : [],
    ),
  )
  return records
    .filter(record => record.kind === 'test-case' && !record.archived)
    .filter(
      record =>
        changed.has(recordKey(record)) ||
        (JSON.stringify(record.payload).match(locatorId) ?? []).some(id => changedLocators.has(id)),
    )
}
