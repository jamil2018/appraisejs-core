import prisma from '@/config/db-config'
import {
  hashQualityJourneyRequirement,
  parseQualityJourneyRequirement,
} from '@/lib/quality-journey/requirement-contracts'
import { environmentFirst, preferredEnvironment, type ProjectDefaults } from '@/lib/workspace-defaults/defaults'
import { readProjectDefaults } from './workspace-defaults-service'

type Row = { id: string; name: string }
type Revision = { contentJson: string; contentHash: string }

function reviewedIds(revision: Revision | null) {
  if (!revision) return
  try {
    const requirement = parseQualityJourneyRequirement(JSON.parse(revision.contentJson))
    if (hashQualityJourneyRequirement(requirement) === revision.contentHash) return requirement.environmentIds
  } catch {
    // An unreadable requirement cannot provide an approved scope for a preference.
  }
}

export function journeyTargets(
  rows: Row[],
  revision: Revision | null,
  design: { environmentId: string | null } | null,
  defaults: ProjectDefaults,
) {
  const ids = reviewedIds(revision)
  const approved = rows.filter(row => ids?.includes(row.id))
  // A verified design binds the exact environment, even when another one was preferred.
  const eligible = design ? rows.filter(row => row.id === design.environmentId) : ids?.length ? approved : rows
  return {
    execution: environmentFirst(eligible, preferredEnvironment(approved, defaults, 'journeyExecutionEnvironmentId')),
    discoveryPreference: preferredEnvironment(approved, defaults, 'journeyExplorationEnvironmentId'),
  }
}

/** Only for a fresh request. Existing permission cards and evidence use their frozen snapshots. */
export async function readJourneyTargets(projectId: string, journeyId: string, revisionId?: string) {
  const [rows, revision, design, defaults] = await Promise.all([
    prisma.environment.findMany({
      where: { targetProjectId: projectId, archivedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    revisionId
      ? prisma.qualityJourneyRevision.findFirst({
          where: { id: revisionId, journeyId, journey: { targetProjectId: projectId } },
          select: { contentJson: true, contentHash: true },
        })
      : null,
    prisma.journeyDesign.findFirst({
      where: { journeyId, targetProjectId: projectId },
      select: { environmentId: true },
    }),
    readProjectDefaults(projectId),
  ])
  return { rows, ...journeyTargets(rows, revision, design, defaults) }
}
