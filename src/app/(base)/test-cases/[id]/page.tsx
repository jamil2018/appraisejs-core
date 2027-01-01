import Link from 'next/link'
import { notFound } from 'next/navigation'

import { EntityHeader } from '@/components/data-state/entity-screen'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { authoringHref, authoringReturnTo, scenarioDraftHref, withAuthoringReturn } from '@/lib/authoring-location'
import { requireActiveProject } from '@/lib/active-project'
import { nameLocatorsInText } from '@/lib/locator-step-text'
import { ActionInvocationSummary } from '@/components/diagram/action-invocation-summary'
import { readSavedActionDisplays } from '@/services/test-case/saved-action-display'
import { SavedScenarioFlow, type SavedScenarioStep } from './saved-scenario-flow'
import { readLocatorNames } from '@/services/test-case/locator-names'
import { journeyArtifactView } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import { getTestCaseByIdOrThrow } from '@/services/test-case/test-case-service'
import prisma from '@/config/db-config'
import {
  hasTestCaseEditCoverage,
  isOutsideJourneys,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { ServiceError } from '@/services/shared/errors'

export const metadata = { title: 'Test Scenario' }

type TestCase = Awaited<ReturnType<typeof getTestCaseByIdOrThrow>>

function TestCaseSteps({ steps, projectId }: { steps: SavedScenarioStep[]; projectId: string }) {
  if (!steps.length) return <p className="text-sm text-muted-foreground">No steps have been saved for this test scenario.</p>
  return (
    <ol className="space-y-2" aria-label="Saved test steps">
      {steps.map((step, index) => (
        <li key={step.id} className="flex gap-3 rounded-lg border border-border p-3 text-sm">
          <span className="text-muted-foreground">{index + 1}</span>
          <div className="min-w-0 flex-1 space-y-2">
            {step.label && <p className="font-medium">{step.label}</p>}
            <p className="whitespace-pre-wrap text-muted-foreground">{step.words}</p>
            <ActionInvocationSummary action={step.action} projectId={projectId} />
          </div>
        </li>
      ))}
    </ol>
  )
}

function TestCaseDetails({
  testCase,
  steps,
  placements,
  flow,
  projectId,
  embedded,
  canEdit,
  outsideJourneys,
  back,
}: {
  testCase: TestCase
  steps: SavedScenarioStep[]
  placements: Array<{ module: string; suite: string; href: string }>
  flow: boolean
  projectId: string
  embedded: boolean
  canEdit: boolean
  outsideJourneys: boolean
  back?: string
}) {
  const id = testCase.id
  const scope = back ? new URL(back, 'http://appraise.local').searchParams : null
  const duplicate = scenarioDraftHref(
    projectId,
    'new',
    scope?.get('suite') ?? undefined,
    scope?.get('module') ?? undefined,
    testCase.id,
  )
  const detail = withProjectScope('/test-cases/' + encodeURIComponent(id), projectId)
  const detailHref = back ? withAuthoringReturn(detail, back) : detail
  const flowHref = detailHref + '&view=flow'
  const editor = withProjectScope(`/test-cases/modify/${encodeURIComponent(id)}`, projectId)

  return (
    <div className="space-y-4">
      <EntityHeader
        title={testCase.title}
        context="Test scenario"
        back={
          embedded
            ? undefined
            : {
                href: back ?? withProjectScope('/test-cases', projectId),
                label: back ? 'Back to Authoring' : 'Back to test scenarios',
              }
        }
      >
        {!embedded && (
          <div className="flex flex-wrap gap-2">
            <Button nativeButton={false} render={<Link href={flow ? detailHref : flowHref} />} size="sm" variant="outline">
              {flow ? 'View steps' : 'View flow'}
            </Button>
            {canEdit && <>
            <Button
              nativeButton={false}
              render={<Link href={back ? withAuthoringReturn(editor, back) : editor} />}
              size="sm"
              variant="outline"
            >
              Edit test scenario
            </Button>
            <Button nativeButton={false} render={<Link href={duplicate} />} size="sm" variant="outline">
              Duplicate as draft
            </Button>
            </>}
          </div>
        )}
      </EntityHeader>
      {!embedded && outsideJourneys && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="outline">Not reviewed</Badge>
          <p>Journeys don’t use this test, so you can change it.</p>
        </div>
      )}
      {!embedded && !canEdit && (
        <p role="status" className="text-sm text-muted-foreground">
          Editing is unavailable because the required coverage and association checks could not be verified for this
          scenario.
        </p>
      )}
      {!embedded && placements.length > 0 && <section aria-label="Scenario placement" className="space-y-1 text-sm">
        <p className="text-muted-foreground">Module / suite</p>
        <ul className="space-y-1">
          {placements.map(item => <li key={item.href}><Link className="app-focus underline" href={item.href}>{item.module} / {item.suite}</Link></li>)}
        </ul>
      </section>}
      {testCase.description && (
        <Card>
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-sm">Description</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{testCase.description}</p>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-sm">{flow ? "Test scenario flow" : "Test steps"}</CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          {flow ? <SavedScenarioFlow steps={steps} projectId={projectId} /> : <TestCaseSteps steps={steps} projectId={projectId} />}
        </CardContent>
      </Card>
    </div>
  )
}

export default async function TestCaseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ project?: string; view?: string; back?: string }>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query.project)
  const testCase = await getTestCaseByIdOrThrow(id, project.id).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  const embedded = query.view === journeyArtifactView
  const canEdit = !embedded && (await hasTestCaseEditCoverage(prisma, project.id, testCase.id))
  const outsideJourneys = await isOutsideJourneys(prisma, project.id, { kind: 'TEST_CASE', resourceId: testCase.id })
  const [locatorNames, actions, suites] = await Promise.all([
    readLocatorNames(testCase.steps, project.id),
    readSavedActionDisplays(testCase.steps, project.id),
    prisma.testSuite.findMany({
      where: { targetProjectId: project.id, archivedAt: null, id: { in: testCase.testSuiteIds }, module: {targetProjectId: project.id, archivedAt: null} },
      select: { id: true, name: true, module: { select: { id: true, name: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
  ])
  const steps = testCase.steps.toSorted((left, right) => left.order - right.order).map(step => ({
    id: step.id, label: step.label, words: nameLocatorsInText(step.gherkinStep, locatorNames), action: actions[step.id] ?? null,
  }))
  const placements = suites.map(suite => ({
    module: suite.module.name, suite: suite.name,
    href: authoringHref(project.id, { module: suite.module.id, suite: suite.id, q: testCase.title, preview: testCase.id }),
  }))
  return (
    <TestCaseDetails
      testCase={testCase}
      steps={steps}
      placements={placements}
      flow={!embedded && query.view === 'flow'}
      projectId={project.id}
      embedded={embedded}
      canEdit={canEdit}
      outsideJourneys={outsideJourneys}
      back={authoringReturnTo(query.back, project.id)}
    />
  )
}
