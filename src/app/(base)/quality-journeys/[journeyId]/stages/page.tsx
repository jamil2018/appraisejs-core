import { notFound, redirect } from 'next/navigation'
import { BackLink } from '@/components/navigation/back-link'
import PageHeader from '@/components/typography/page-header'
import prisma from '@/config/db-config'
import { requireActiveProject } from '@/lib/active-project'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { withProjectScope } from '@/lib/project-scope'
import { listJourneyStageVersions, readJourneyStagePins } from '@/services/coordinator/journey-stage-registry'
import { StageEditor } from './stage-editor'

export const metadata = { title: 'Journey stages' }

export default async function JourneyStagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ journeyId: string }>
  searchParams: Promise<{ project?: string }>
}) {
  const [{ journeyId }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query.project)
  if (!journeyStudioEnabled)
    redirect(withProjectScope(`/quality-journeys/${encodeURIComponent(journeyId)}`, project.id))
  const journey = await prisma.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId: project.id },
    select: {
      stage: true,
      status: true,
      templateSelection: { select: { templateVersion: { select: { name: true, version: true } } } },
      _count: { select: { executionCycles: true, executionConsents: true } },
    },
  })
  if (!journey) notFound()
  const [versions, pins] = await Promise.all([
    listJourneyStageVersions(project.id),
    readJourneyStagePins(project.id, journeyId),
  ])
  return (
    <div className="max-w-3xl space-y-5">
      <BackLink href={withProjectScope(`/quality-journeys/${encodeURIComponent(journeyId)}`, project.id)}>
        Back to Journey
      </BackLink>
      <PageHeader>Journey stages</PageHeader>
      {journey.templateSelection && (
        <p className="text-sm text-muted-foreground">
          Template · {journey.templateSelection.templateVersion.name} v
          {journey.templateSelection.templateVersion.version}
        </p>
      )}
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
