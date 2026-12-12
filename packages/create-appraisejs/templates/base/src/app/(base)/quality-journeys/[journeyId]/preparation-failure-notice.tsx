import type { ReactNode } from 'react'
import { withProjectScope } from '@/lib/project-scope'
import type { readPreparationFailure } from '@/lib/quality-journey/preparation-failure'

type PreparationFailure = NonNullable<ReturnType<typeof readPreparationFailure>>

function mismatchText(mismatch: PreparationFailure['stepMismatch']) {
  if (!mismatch) return
  const scenario = 'The mapping for scenario ' + mismatch.scenario
  const steps = 'steps' in mismatch ? mismatch.steps.join(', ') : null
  switch (mismatch.reason) {
    case 'OMITTED':
      return scenario + ' omitted approved step numbers ' + steps + '.'
    case 'OUT_OF_ORDER':
      return scenario + ' mapped approved step numbers ' + steps + ' out of order.'
    case 'MIXED_REFERENCES':
      return scenario + ' mixed explicit and missing approved step references.'
    case 'OUTSIDE_APPROVAL':
      return scenario + ' mapped an operation outside the approved steps.'
  }
}

export function PreparationFailureNotice({
  failure,
  projectId,
  journeyId,
  children,
}: {
  failure: PreparationFailure
  projectId?: string
  journeyId?: string
  children?: ReactNode
}) {
  const mismatch = mismatchText(failure.stepMismatch)
  return (
    <div className="space-y-2 rounded-lg border border-warning-border bg-warning-surface p-3 text-sm">
      <p className="font-medium">{failure.summary}</p>
      {failure.detail && <p>{failure.detail}</p>}
      {failure.stepIssue && (
        <>
          {mismatch && <p>{mismatch}</p>}
          {projectId && journeyId && (
            <a
              className="underline underline-offset-4"
              href={withProjectScope(
                '/quality-journeys/' + encodeURIComponent(journeyId) + '/artifacts?kind=SCENARIO_REVISION',
                projectId,
              )}
            >
              Review the approved scenarios
            </a>
          )}
          {!failure.requiresScenarioReview && (
            <p>Use Operator preparation when it becomes available to map the same approved steps.</p>
          )}
          {projectId && (
            <p>
              If the scenario needs a missing prerequisite or different behavior,{' '}
              <a className="underline underline-offset-4" href={withProjectScope('/quality-journeys/new', projectId)}>
                start a new Journey
              </a>{' '}
              to review the revised steps.
            </p>
          )}
        </>
      )}
      {failure.locatorIssue && (
        <>
          <p>
            In Operator preparation, use a locator ID listed under{' '}
            <strong>Approved scenarios and available mappings</strong>.
            {failure.locatorIssue === 'UNRESOLVED' &&
              ' For an observation, you can also supply a reviewed CSS selector.'}
          </p>
          {projectId && (
            <p>
              If the required locator is missing,{' '}
              <a className="underline underline-offset-4" href={withProjectScope('/locators', projectId)}>
                add it in this project’s Locators
              </a>{' '}
              and{' '}
              <a className="underline underline-offset-4" href={withProjectScope('/quality-journeys/new', projectId)}>
                start a new Journey
              </a>{' '}
              so Discovery can review it. This Journey’s approved locator set is fixed.
            </p>
          )}
        </>
      )}
      {children}
    </div>
  )
}
