import { readJourneyStageGate } from '@/services/coordinator/journey-stage-gate'
import type { JourneyStageDefinition } from '@/lib/quality-journey/stage-definition'
import { StageFinding } from './stage-finding'
import { ConnectedStageReview } from './connected-stage-review'

export async function PinnedStage({
  scope,
  point,
}: {
  scope: { targetProjectId: string; journeyId: string; executionCycleId?: string }
  point: JourneyStageDefinition['insertionPoint']
}) {
  const gate = await readJourneyStageGate(scope, point)
  if (!gate) return null
  return (
    <section aria-label="Pinned Journey stage" className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {point === 'BEFORE_EXECUTION' ? 'Before execution' : 'After results'} · Version {gate.version.version}
      </p>
      <StageFinding definition={gate.version.definition} finding={gate.finding} />
      {gate.blocked && (
        <p className="text-sm" role="status">
          {point === 'BEFORE_EXECUTION'
            ? 'Execution requires verified preparation for every selected check.'
            : 'Closure requires verified passing results for every run.'}
        </p>
      )}
      {point === 'AFTER_RESULTS' &&
        scope.executionCycleId &&
        gate.input.kind === 'RUN_EVIDENCE' &&
        gate.input.result !== 'UNAVAILABLE' && (
          <ConnectedStageReview
            key={JSON.stringify([scope.executionCycleId, gate.version.id, gate.input])}
            projectId={scope.targetProjectId}
            journeyId={scope.journeyId}
            executionCycleId={scope.executionCycleId}
            stageVersionId={gate.version.id}
          />
        )}
    </section>
  )
}
