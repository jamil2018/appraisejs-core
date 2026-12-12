import prisma from '@/config/db-config'
import { readJourneyStageVersion } from '@/services/coordinator/journey-stage-registry'

export async function TemplateProvenance({
  projectId,
  journeyId,
  testRunId,
}: {
  projectId: string
  journeyId?: string
  testRunId?: string
}) {
  if (testRunId) {
    const binding = await prisma.qualityJourneyExecutionTestRun.findFirst({
      where: { testRunId, executionCycle: { targetProjectId: projectId }, testRun: { targetProjectId: projectId } },
      select: { executionCycle: { select: { journeyId: true } } },
    })
    journeyId = binding?.executionCycle.journeyId
  }
  if (!journeyId) return null
  const journey = await prisma.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId: projectId },
    select: {
      templateSelection: { select: { templateVersion: true } },
      extensionPins: {
        where: { targetProjectId: projectId },
        select: { stageVersion: true },
      },
    },
  })
  const version = journey?.templateSelection?.templateVersion
  if (!version || version.targetProjectId !== projectId) return null
  const stageIds = [version.beforeStageVersionId, version.afterStageVersionId].filter(Boolean)
  const stages = journey.extensionPins.flatMap(({ stageVersion }) => {
    if (stageVersion.targetProjectId !== projectId || !stageIds.includes(stageVersion.id)) return []
    try {
      return [readJourneyStageVersion(stageVersion)]
    } catch {
      return []
    }
  })
  return (
    <section aria-label="Journey configuration" className="min-w-0 space-y-1 rounded-xl border p-3 text-sm">
      <p className="break-words font-medium">
        Journey template · {version.name} v{version.version}
      </p>
      {stages.length > 0 && (
        <ul className="space-y-1 text-muted-foreground">
          {stages.map(stage => (
            <li key={stage.id} className="break-words">
              {stage.definition.insertionPoint === 'BEFORE_EXECUTION' ? 'Before execution' : 'After results'} ·{' '}
              {stage.definition.title} v{stage.version}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
