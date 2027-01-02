import { z } from 'zod'
import { qualityJourneyIdentifierSchema } from './contracts'

const scope = z.object({
  title: z.string().min(1),
  requirementIds: z.array(qualityJourneyIdentifierSchema).optional(),
  steps: z.array(z.object({ action: z.string() })).optional(),
})

function groupingKey(row: Pick<Row, 'behavioralIntentJson' | 'scenarioRevisionId'>) {
  const parsed = scope.parse(JSON.parse(row.behavioralIntentJson))
  const page = /^Open (\/(?!\/)[A-Za-z0-9/_~.%-]{0,160}) as a visitor$/.exec(parsed.steps?.[0]?.action ?? '')?.[1]
  const key = page
    ? `page:${page}`
    : parsed.requirementIds?.length
      ? `requirements:${JSON.stringify([...new Set(parsed.requirementIds)].sort())}`
      : `scenario:${row.scenarioRevisionId}`

  return { key, page, title: parsed.title }
}

// Step identifiers distinguish approval lineage, not authored behavior. This
// preflight is only a proposal. Preparation also requires one canonical target.
function sameAuthoredIntent(row: Row) {
  const intent = JSON.parse(row.behavioralIntentJson) as { steps?: Array<Record<string, unknown>> }
  const steps = intent.steps?.map(step => ({ ...step, stepId: undefined }))
  return JSON.stringify([{ ...intent, steps }, row.enrichmentJson])
}

/** Deterministic same-page or exact-requirement grouping inside one reviewed destination module.
 * The caller supplies the exact approved portfolio (or displayed review candidates). No title
 * similarity, arbitrary agent IDs, query credentials or cross-module reuse participates. */
function reviewedScenarioSuiteGroups(rows: readonly Row[]) {
  const groups = new Map<
    string,
    { title: string; page?: string; scenarioRevisionIds: string[]; intents: Set<string> }
  >()
  for (const row of [...rows].sort((a, b) => a.scenarioRevisionId.localeCompare(b.scenarioRevisionId))) {
    const { key, page, title } = groupingKey(row)
    const group = groups.get(key) ?? { title, page, scenarioRevisionIds: [], intents: new Set<string>() }
    group.intents.add(sameAuthoredIntent(row))
    if (title < group.title) group.title = title
    group.scenarioRevisionIds.push(row.scenarioRevisionId)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    if (group.scenarioRevisionIds.length > 1 && group.intents.size === 1)
      return { name: group.title, scenarioRevisionIds: group.scenarioRevisionIds, sharedTarget: true }
    return {
      name:
        group.scenarioRevisionIds.length > 1
          ? group.page
            ? `Checks on ${group.page}`
            : `${group.title} · related checks`
          : group.title,
      scenarioRevisionIds: group.scenarioRevisionIds,
    }
  })
}

type Row = { scenarioRevisionId: string; behavioralIntentJson: string; enrichmentJson: string }
export type ModuleResolution = {
  destinationModuleId: string
  reusable: ReadonlyArray<{ resourceKind: string; resourceId: string; requirementId: string }>
}

/** The scenario revision binds the assumptions and the completed Discovery revision.
 * An explicit module must be compatible with this scenario's requirements. */
export function reviewedModule(row: Row, resolution: ModuleResolution) {
  const refs = z.object({ resourceAssumptionIds: z.array(z.string()) }).parse(JSON.parse(row.enrichmentJson))
  const modules = [...new Set(refs.resourceAssumptionIds.filter(id => id.startsWith('module:')))]
  if (!modules.length) return resolution.destinationModuleId
  const { requirementIds } = scope.parse(JSON.parse(row.behavioralIntentJson))
  const compatible = resolution.reusable.some(
    resource =>
      resource.resourceKind === 'MODULE' &&
      resource.resourceId === modules[0] &&
      (resource.resourceId === 'module:' + resolution.destinationModuleId ||
        requirementIds?.includes(resource.requirementId)),
  )
  return modules.length === 1 && compatible ? modules[0]!.slice('module:'.length) : null
}

export function reviewedPlacements(rows: readonly Row[], resolution: ModuleResolution, distinguishLive = false) {
  const partitions = new Map<string, Row[]>()
  for (const row of rows) {
    const moduleId = reviewedModule(row, resolution)
    if (!moduleId) return null
    const partition = partitions.get(moduleId) ?? []
    partition.push(row)
    partitions.set(moduleId, partition)
  }
  const live = new Map<string, string>()
  if (distinguishLive) {
    for (const row of rows) {
      const intent = scope.parse(JSON.parse(row.behavioralIntentJson))
      if (intent.steps?.some(step => step.action === 'Observe the live search results'))
        live.set(row.scenarioRevisionId, 'Live results · ' + intent.title)
    }
  }
  return [...partitions].flatMap(([moduleId, members]) =>
    reviewedScenarioSuiteGroups(members).map(group => {
      const ids = group.scenarioRevisionIds
      const labelLive = !group.sharedTarget && ids.length > 1 && ids.every(id => live.has(id))
      const caseTitles = labelLive ? ids.map(id => live.get(id)!) : undefined
      return { moduleId, ...group, ...(caseTitles && { name: 'Live search · ' + group.name, caseTitles }) }
    }),
  )
}
