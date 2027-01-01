import { z } from 'zod'
import { qualityJourneyIdentifierSchema } from './contracts'

const scope = z.object({
  title: z.string().min(1),
  requirementIds: z.array(qualityJourneyIdentifierSchema).optional(),
  steps: z.array(z.object({ action: z.string() })).optional(),
})

/** Deterministic same-page or exact-requirement grouping inside one reviewed destination module.
 * The caller supplies the exact approved portfolio (or displayed review candidates). No title
 * similarity, arbitrary agent IDs, query credentials or cross-module reuse participates. */
export function reviewedScenarioSuiteGroups(rows: readonly { scenarioRevisionId: string; behavioralIntentJson: string }[]) {
  const groups = new Map<string, { title: string; page?: string; scenarioRevisionIds: string[] }>()
  for (const row of [...rows].sort((a, b) => a.scenarioRevisionId.localeCompare(b.scenarioRevisionId))) {
    const parsed = scope.parse(JSON.parse(row.behavioralIntentJson))
    const page = /^Open (\/(?!\/)[A-Za-z0-9/_~.%-]{0,160}) as a visitor$/.exec(parsed.steps?.[0]?.action ?? '')?.[1]
    const key = page ? `page:${page}` : parsed.requirementIds?.length
      ? `requirements:${JSON.stringify([...new Set(parsed.requirementIds)].sort())}`
      : `scenario:${row.scenarioRevisionId}`
    const group = groups.get(key) ?? { title: parsed.title, page, scenarioRevisionIds: [] }
    group.scenarioRevisionIds.push(row.scenarioRevisionId)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => ({
    name: group.scenarioRevisionIds.length > 1
      ? group.page ? `Checks on ${group.page}` : `${group.title} · related checks`
      : group.title,
    scenarioRevisionIds: group.scenarioRevisionIds,
  }))
}
