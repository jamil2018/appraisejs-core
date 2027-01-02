import { evidenceLabels, evidenceState, newestEvidence } from '@/lib/quality-journey/understanding-evidence'
import type { KnowledgeItem } from '@/services/coordinator/project-knowledge-service'
import { withProjectScope } from '@/lib/project-scope'

export type MemoryKind = 'project' | 'feature' | 'subfeature' | 'behavior' | 'fact'
export type MemoryPoint = {
  id: string
  kind: MemoryKind
  evidence?: ReturnType<typeof evidenceState>
  status?: string
  label: string
  detail: string
  relations: { id: string; label: string }[]
  testedWith: string[]
  links: { label: string; href: string }[]
  x: number
  y: number
}

function shortLabel(item: KnowledgeItem) {
  if (item.kind === 'fact') return item.statement.replace(/^The page has a visible /, 'Visible ').replace(/\.$/, '')
  const key = item.sources[0].anchor.slice('requirement-'.length)
  const part = key.split('.').at(-1) ?? ''
  if (/^[a-z]+(?:[-_][a-z]+)+$/i.test(part) && !/^req[-_]/i.test(part)) {
    const words = part.replace(/[-_]/g, ' ')
    return words[0].toUpperCase() + words.slice(1)
  }
  return item.statement
}

type Branch = { source: string; target: string }
function arrange(points: MemoryPoint[], edges: Branch[]) {
  const byId = new Map(points.map(p => [p.id, p]))
  const children = new Map<string, MemoryPoint[]>()
  for (const { source, target } of edges) {
    const group = children.get(source) ?? []
    group.push(byId.get(target)!)
    children.set(source, group)
  }
  // Each feature owns a sector. Recurse within it for nested features.
  const placed = new Set<string>()
  function place(parent: MemoryPoint, angle: number, span: number) {
    const group = children.get(parent.id) ?? []
    const root = parent.kind === 'project'
    const step = root ? (2 * Math.PI) / group.length : span / Math.max(1, group.length - 1)
    group.forEach((child, index) => {
      if (placed.has(child.id)) return
      placed.add(child.id)
      const theta = root
        ? group.length === 1
          ? 0
          : Math.PI + index * step
        : angle + (index - (group.length - 1) / 2) * step
      const radius = Math.max(1.4, 1.2 / step)
      child.x = parent.x + Math.cos(theta) * radius
      child.y = parent.y + Math.sin(theta) * radius
      place(child, theta, root ? Math.min(2.55, step * 0.9) : Math.min(2.2, span * 0.85))
    })
  }
  place(points[0], 0, 2 * Math.PI)
  // Separate labels in neighboring sectors while keeping the project anchored.
  for (let pass = 0; pass < 30; pass++) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i]
      for (let j = 0; j < i; j++) {
        const b = points[j]
        const dx = a.x - b.x,
          dy = a.y - b.y
        if (Math.abs(dx) >= 1.1 || Math.abs(dy) >= 1.05) continue
        const horizontal = Math.abs(dx) > Math.abs(dy)
        const axis = horizontal ? 'x' : 'y'
        const delta = a[axis] - b[axis]
        const amount = ((1.1 - Math.abs(delta)) * (delta < 0 ? -1 : 1)) / (j === 0 ? 1 : 2)
        a[axis] += amount
        if (j !== 0) b[axis] -= amount
      }
    }
  }
  for (const point of points) {
    point.x *= 145
    point.y *= 116
  }
}

export function evidenceHref(run: KnowledgeItem['runs'][number], projectId: string) {
  const scenario = run.scenarioIds?.[0]
  const query = scenario ? '?scenario=' + encodeURIComponent(scenario) : ''
  return withProjectScope('/test-runs/' + encodeURIComponent(run.id) + query, projectId)
}

export function memoryMap(entries: KnowledgeItem[], projectId: string, name: string, filters: string) {
  const points = new Map<string, MemoryPoint>()
  const edges = new Map<string, { id: string; source: string; target: string }>()
  function node(id: string, kind: MemoryKind, label: string, detail: string) {
    const prior = points.get(id)
    if (prior) return prior
    const point: MemoryPoint = {
      id,
      kind,
      label,
      detail,
      relations: [],
      testedWith: [],
      links: [],
      x: 0,
      y: 0,
    }
    points.set(id, point)
    return point
  }
  function connect(a: MemoryPoint, b: MemoryPoint) {
    const id = JSON.stringify([a.id, b.id])
    edges.set(id, { id, source: a.id, target: b.id })
  }
  const root = node('project', 'project', name, name)

  const groups = new Map<string, Set<MemoryPoint>>()
  entries.forEach((item, i) => {
    const point = node('item-' + i, item.kind, item.label ?? shortLabel(item), item.statement)
    const featurePaths = [
      ...new Set(item.sources.flatMap(source => source.features?.map(feature => feature.path.join(' / ')) ?? [])),
    ]
    if (featurePaths.length) point.detail = featurePaths.join(' · ') + '\n' + point.detail
    const latest = newestEvidence(item.runs)[0]
    if (latest?.investigation) point.detail += '\n' + latest.investigation.summary
    else if (latest?.designWarning) point.detail += ' Discovery couldn’t find the expected result.'
    point.evidence = evidenceState(item)
    point.status =
      (item.needsReview ? 'Needs review · ' : '') + (item.kind === 'fact' ? 'Observed' : evidenceLabels[point.evidence])
    for (const source of item.sources) {
      if (!item.sources.some(s => s.features?.length)) connect(root, point)
      for (const feature of source.features ?? []) {
        let parent = root
        const path: string[] = []
        for (const label of feature.path) {
          path.push(label.toLowerCase())
          const branch = node('feature-/' + path.join('/'), path.length === 1 ? 'feature' : 'subfeature', label, label)
          connect(parent, branch)
          parent = branch
        }
        connect(parent, point)
        for (const relation of feature.relationships) {
          const id = 'feature-/' + relation.path.join('/').toLowerCase()
          if (!parent.relations.some(r => r.id === id && r.label === relation.kind))
            parent.relations.push({ id, label: relation.kind })
        }
      }
      const url = source.investigation
        ? withProjectScope(
            '/quality-journeys/' +
              encodeURIComponent(source.journeyId) +
              '?investigationScenario=' +
              encodeURIComponent(source.investigation.scenarioId),
            projectId,
          )
        : withProjectScope('/knowledge/requirements/' + encodeURIComponent(source.id) + '?' + filters, projectId)
      point.links.push({
        label: source.investigation
          ? 'Investigation · ' +
            source.investigation.confidence.toLowerCase() +
            ' · checks ' +
            source.investigation.citations.map(n => (n === 0 ? 'run' : n)).join(', ')
          : item.kind === 'fact'
            ? 'Discovery · ' + item.route
            : item.sources.length > 1
              ? 'Requirement · Revision ' + source.revision
              : 'Requirement',
        href: source.investigation
          ? url +
            (source.investigation.citations.find(n => n > 0)
              ? '#investigation-check-' + source.investigation.citations.find(n => n > 0)
              : '#investigation')
          : url + '#' + encodeURIComponent(source.anchor),
      })
      const journey = withProjectScope('/quality-journeys/' + encodeURIComponent(source.journeyId), projectId)
      if (!point.links.some(link => link.href === journey)) point.links.push({ label: 'Journey', href: journey })
    }
    for (const run of newestEvidence(item.runs)) {
      if (run.investigation)
        point.links.push({
          label: 'Investigation',
          href:
            withProjectScope(
              '/quality-journeys/' +
                encodeURIComponent(run.investigation.journeyId) +
                (run.investigation.scenarioId
                  ? '?investigationScenario=' + encodeURIComponent(run.investigation.scenarioId)
                  : ''),
              projectId,
            ) + '#investigation',
        })
      const date = run.completedAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
      point.links.push({
        label: evidenceLabels[run.state ?? 'verified'] + ' · ' + date,
        href: evidenceHref(run, projectId),
      })
      if (run.state && run.state !== 'verified') continue
      for (const scenario of run.scenarioIds ?? []) {
        const key = JSON.stringify([run.id, scenario])
        const group = groups.get(key) ?? new Set<MemoryPoint>()
        group.add(point)
        groups.set(key, group)
      }
    }
  })
  for (const group of groups.values()) {
    for (const point of group)
      for (const other of group)
        if (point !== other && !point.testedWith.includes(other.id)) point.testedWith.push(other.id)
  }
  const nodes = [...points.values()]
  const links = [...edges.values()]
  arrange(nodes, links)
  return { nodes, edges: links }
}

export function visibleBranch(edges: Branch[], collapsed: Set<string>, start = 'project') {
  const visible = new Set([start])
  for (const { source, target } of edges) if (visible.has(source) && !collapsed.has(source)) visible.add(target)
  return visible
}
