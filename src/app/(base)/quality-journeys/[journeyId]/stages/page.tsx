import Link from 'next/link'
import { notFound } from 'next/navigation'
import prisma from '@/config/db-config'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { listJourneyStageVersions, readJourneyStagePins } from '@/services/coordinator/journey-stage-registry'
import { StageEditor } from './stage-editor'

export default async function JourneyStagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ journeyId: string }>
  searchParams: Promise<{ project?: string }>
}) {
  const [{ journeyId }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query.project)
  const journey = await prisma.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId: project.id },
    select: { stage: true, status: true, _count: { select: { executionCycles: true, executionConsents: true } } },
  })
  if (!journey) notFound()
  const [versions, pins] = await Promise.all([
    listJourneyStageVersions(project.id),
    readJourneyStagePins(project.id, journeyId),
  ])
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4">
      <Link
        href={withProjectScope(`/quality-journeys/${encodeURIComponent(journeyId)}`, project.id)}
        className="app-focus text-sm underline"
      >
        Back to Journey
      </Link>
      <h1 className="text-xl font-semibold">Journey stages</h1>
      <StageEditor
        projectId={project.id}
        journeyId={journeyId}
        versions={versions}
        pins={pins}
        mutable={journey.status === 'ACTIVE' && journey.stage !== 'CLOSED'}
        canPinBefore={
          journey._count.executionCycles === 0 &&
          journey._count.executionConsents === 0 &&
          !['EXECUTION', 'TRIAGE', 'REPORT_REVIEW'].includes(journey.stage)
        }
      />
    </div>
  )
}
