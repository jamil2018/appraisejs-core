import { withProjectScope } from '@/lib/project-scope'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { readPreparationFailure } from '@/lib/quality-journey/preparation-failure'
import { ObservedPreparationFailure } from './observed-preparation-failure'
import { PreparationFailureNotice } from './preparation-failure-notice'

type AutomationContext = {
  scenarioRevisionIds: string[]
  incompletePreparation?: boolean
  remediation?: { verifiedExploreRepair?: unknown } | null
  materializations: Array<{
    scenarioRevisionId: string
    status: string
    preparedCapsule: { status: string } | null
    preparationVerified: boolean
    failureKind?: string | null
  }>
}

/** Read-only Phase 6 projection. Materialization is worker-authorized and is
 * deliberately performed through the leased MCP/HTTP ingress, never a browser
 * button that could manufacture an owner token. */

export function AutomationMaterializationStatus({
  context,
  failure,
  liveFailure,
  hideReadyCount,
  projectId,
  journeyId,
}: {
  context: AutomationContext | null
  failure?: ReturnType<typeof readPreparationFailure>
  liveFailure?: boolean
  hideReadyCount?: boolean
  projectId?: string
  journeyId?: string
}) {
  if (!context)
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Test preparation</CardTitle>
          <CardDescription>Waiting for approved test scenarios before preparation can begin.</CardDescription>
        </CardHeader>
      </Card>
    )
  const successful = context.materializations.filter(item => item.preparationVerified)
  const needsRepreparation =
    context.incompletePreparation ||
    context.materializations.some(item => item.preparedCapsule && !item.preparationVerified)
  const materialized = new Set(successful.map(item => item.scenarioRevisionId))
  const failures = context.materializations.filter(item => item.status === 'FAILED')
  return (
    <section aria-label="Test preparation" className="space-y-2">
      {context.remediation?.verifiedExploreRepair ? (
        <p className="text-sm text-muted-foreground">
          {materialized.size === context.scenarioRevisionIds.length
            ? 'Appraise corrected the test-script timing issue. The rerun requires permission.'
            : 'Appraise verified a test-script timing issue and is preparing the correction.'}
        </p>
      ) : null}
      {!hideReadyCount && (
        <p className="text-sm">
          {materialized.size} of {context.scenarioRevisionIds.length} approved scenarios ready to run.
        </p>
      )}
      {needsRepreparation && (
        <div className="space-y-1 text-sm">
          <p>Appraise could not verify this preparation against the approved steps. New preparation is required.</p>
          {projectId && journeyId && (
            <a
              className="underline"
              href={withProjectScope(
                `/quality-journeys/${encodeURIComponent(journeyId)}/artifacts?kind=SCENARIO_REVISION`,
                projectId,
              )}
            >
              Review the approved scenarios
            </a>
          )}
          {projectId && (
            <p>
              <a className="underline" href={withProjectScope('/quality-journeys/new', projectId)}>
                Start a new Journey
              </a>
              {' to review and prepare the checks again.'}
            </p>
          )}
        </div>
      )}
      {failure && <PreparationFailureNotice failure={failure} projectId={projectId} journeyId={journeyId} />}
      {!failure && liveFailure && <ObservedPreparationFailure />}
      {failures.length > 0 && (
        <p className="text-sm text-warning">
          {`Preparation failed for ${failures.length} approved ${failures.length === 1 ? 'scenario' : 'scenarios'}.`}
        </p>
      )}
    </section>
  )
}
