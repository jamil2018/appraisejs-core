import { createHash } from 'node:crypto'

type Prepared = { preparedCapsuleId: string }

// SQLite requires the binding to reference a real frozen capsule. Anchor on
// the first member and commit to the ordered group in the immutable run ID.
// Old runs remain singletons, even in a cycle containing multiple capsules.
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}
export function groupedRunId(cycleId: string, sources: Prepared[]) {
  return 'qjgtr_' + sources.length + '_' + digest(cycleId) + '_' + digest(sources.map(s => s.preparedCapsuleId))
}
export function preparedRunMembers<T extends Prepared>(sources: T[], bindingId: string, testRunId: string): T[] {
  if (!testRunId.startsWith('qjgtr_')) return sources.filter(s => s.preparedCapsuleId === bindingId)
  const match = /^qjgtr_([1-9]\d{0,2})_[a-f0-9]{32}_([a-f0-9]{32})$/.exec(testRunId)
  const start = sources.findIndex(s => s.preparedCapsuleId === bindingId)
  if (!match || start < 0 || Number(match[1]) < 2) return []
  const members = sources.slice(start, start + Number(match[1]))
  return members.length === Number(match[1]) && digest(members.map(m => m.preparedCapsuleId)) === match[2]
    ? members
    : []
}

type Runnable = Prepared & { testCaseId: string; suiteId: string; nativeTarget?: string; resourceHashes: unknown }
export function preparedRunGroups<T extends Runnable>(sources: T[]) {
  const groups: { id: string; members: T[] }[] = []
  const cases = new Set<string>()
  const hashes = new Map<string, string>()
  let expressionLength = 0
  let current: T[] = []
  const finish = () => {
    if (current.length) groups.push({ id: current[0]!.preparedCapsuleId, members: current })
    current = []
    cases.clear()
    hashes.clear()
    expressionLength = 0
  }
  for (const source of sources) {
    // Native plans have one entry point. The Cucumber command receipt bounds
    // the tag expression at 4096 characters, including its authored hash.
    if (source.nativeTarget || !Array.isArray(source.resourceHashes)) {
      finish()
      groups.push({ id: source.preparedCapsuleId, members: [source] })
      continue
    }
    const cost = 128 + source.testCaseId.length + source.suiteId.length
    if (
      expressionLength + cost > 4096 ||
      cases.has(source.testCaseId) ||
      source.resourceHashes.some(r => hashes.has(r.id) && hashes.get(r.id) !== r.contentHash)
    )
      finish()
    current.push(source)
    expressionLength += cost
    cases.add(source.testCaseId)
    for (const resource of source.resourceHashes) hashes.set(resource.id, resource.contentHash)
  }
  finish()
  return groups
}

export function matchesRunCases(
  members: { testCaseId: string; suiteId: string }[],
  links: { testCaseId: string; testSuiteId: string | null }[],
) {
  const pairs = new Map(members.map(m => [m.testCaseId, m.suiteId]))
  return (
    members.length > 0 &&
    pairs.size === members.length &&
    links.length === members.length &&
    links.every(link => pairs.get(link.testCaseId) === link.testSuiteId && pairs.delete(link.testCaseId))
  )
}
