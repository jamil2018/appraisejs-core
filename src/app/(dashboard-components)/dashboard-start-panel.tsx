import Link from 'next/link'
import { ArrowRight, CheckCircle2, CircleDashed, Wrench } from 'lucide-react'

import FirstTestForm from '@/components/first-test/first-test-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { EntityMetrics } from '@/services/dashboard/dashboard-service'
import { withProjectScope } from '@/lib/project-scope'

export type DashboardExperienceState = 'empty' | 'untested' | 'populated'

export function getDashboardExperienceState(metrics: EntityMetrics): DashboardExperienceState {
  if (metrics.testCasesCount === 0 && metrics.testSuitesCount === 0 && metrics.qualityJourneysCount === 0)
    return 'empty'
  return metrics.completedTestRunsCount === 0 ? 'untested' : 'populated'
}

const stateCopy = {
  empty: {
    title: 'Start with a requirement you need to trust',
    description:
      'This workspace has no Journey or authored tests yet. A Quality Journey guides an assistant from a brief through evidence and review.',
  },
  untested: {
    title: 'Turn prepared work into evidence',
    description:
      'This workspace contains a Journey or authored tests, but no completed run has demonstrated its current quality yet.',
  },
  populated: {
    title: 'Continue the quality workflow',
    description:
      'Completed-run evidence is available below. Start or resume a Quality Journey for the next requirement.',
  },
} satisfies Record<DashboardExperienceState, { title: string; description: string }>

export function DashboardStartPanel({
  entityMetrics,
  projectId,
  unfinishedJourneyId,
  firstTestAddress,
}: {
  entityMetrics: EntityMetrics
  projectId: string
  unfinishedJourneyId?: string
  /** An address this project can already test, offered while it has no tests. */
  firstTestAddress?: string
}) {
  const state = getDashboardExperienceState(entityMetrics)
  const copy = stateCopy[state]
  const journeyPath = withProjectScope(
    unfinishedJourneyId ? '/quality-journeys/' + encodeURIComponent(unfinishedJourneyId) : '/quality-journeys/new',
    projectId,
  )

  return (
    <Card className="grid gap-4 border-border/60 p-4 sm:p-5">
      <CardHeader className="min-w-0 gap-2 p-0">
        <CardTitle className="text-base">{copy.title}</CardTitle>
        <CardDescription className="max-w-prose">{copy.description}</CardDescription>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Workspace readiness">
          <li className="flex items-center gap-2">
            {state === 'empty' ? (
              <CircleDashed aria-hidden="true" className="size-4 shrink-0" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            )}
            {state === 'empty' ? 'No Journey or authored tests yet' : 'Workspace has prepared quality work'}
          </li>
        </ul>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2 p-0">
        <Button render={<Link href={journeyPath} />} nativeButton={false}>
          {unfinishedJourneyId ? 'Resume Quality Journey' : 'Start a Quality Journey'}
          <ArrowRight aria-hidden="true" />
        </Button>
        <Button
          render={<Link href={withProjectScope('/test-cases/create', projectId)} />}
          nativeButton={false}
          variant="ghost"
        >
          <Wrench aria-hidden="true" /> Manual test design
        </Button>
      </CardContent>
      {state === 'empty' && firstTestAddress && (
        <CardContent className="space-y-2 border-t border-border p-0 pt-4">
          <h3 className="text-sm font-medium">Or get a first passing test without AI</h3>
          <FirstTestForm
            projectId={projectId}
            defaultAddress={firstTestAddress}
            nativeReview={process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'}
          />
        </CardContent>
      )}
    </Card>
  )
}
