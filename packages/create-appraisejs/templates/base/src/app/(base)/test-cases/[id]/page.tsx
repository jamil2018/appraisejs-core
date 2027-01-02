import { hasNativeScenarioBindings } from '@/lib/engine-native/native-scenario-bindings'
import { readModulePaths } from '@/services/shared/module-paths'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { EntityHeader } from '@/components/data-state/entity-screen'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { authoringHref, authoringReturnTo, scenarioDraftHref, withAuthoringReturn } from '@/lib/authoring-location'
import { requireActiveProject } from '@/lib/active-project'
import { safeActionText } from '@/lib/action-invocation-display'
import { nameLocatorsInText } from '@/lib/locator-step-text'
import { ActionInvocationSummary } from '@/components/diagram/action-invocation-summary'
import { readSavedScenarioLineage } from '@/services/test-case/saved-scenario-lineage'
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
  isIndependentNativePreview,
} from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { ServiceError } from '@/services/shared/errors'
import { NativeSourceReview } from './native-source-review'
import { NativeSessionResourceEditor } from './native-session-resource-editor'
import { NativeFlowEditor } from './native-flow-editor'
import { NativeApiClientResourceEditor } from './native-api-client-resource-editor'
import { parseNativeSessionConfiguration } from '@/lib/engine-native/native-session-authoring'
import { readLatestNativeQualification } from '@/services/engine-native/qualification-history'

export const metadata = { title: 'Test Scenario' }

type TestCase = Awaited<ReturnType<typeof getTestCaseByIdOrThrow>>

function TestCaseSteps({ steps, projectId }: { steps: SavedScenarioStep[]; projectId: string }) {
  if (!steps.length)
    return <p className="text-sm text-muted-foreground">No steps have been saved for this test scenario.</p>
  return (
    <ol className="space-y-2" aria-label="Saved test steps">
      {steps.map((step, index) => (
        <li key={step.id} className="flex gap-3 rounded-lg border border-border p-3 text-sm">
          <span className="text-muted-foreground">{index + 1}</span>
          <div className="min-w-0 flex-1 space-y-2">
            {step.label && <p className="font-medium">{step.label}</p>}
            <p className="whitespace-pre-wrap text-muted-foreground">{step.words}</p>
            {step.approvedStepId && (
              <p className="break-all text-xs text-muted-foreground">
                Approved step <code>{step.approvedStepId}</code>
              </p>
            )}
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
  lineage,
  capsuleId,
  flow,
  projectId,
  embedded,
  canEdit,
  outsideJourneys,
  nativeReview,
  nativeRunEnabled,
  previousNativeRun,
  back,
}: {
  testCase: TestCase
  steps: SavedScenarioStep[]
  placements: Array<{ module: string; suite: string; href: string }>
  lineage: Awaited<ReturnType<typeof readSavedScenarioLineage>>
  capsuleId?: string
  flow: boolean
  projectId: string
  embedded: boolean
  canEdit: boolean
  outsideJourneys: boolean
  nativeReview: boolean
  nativeRunEnabled: boolean
  previousNativeRun?: Awaited<ReturnType<typeof readLatestNativeQualification>>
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
  const detail =
    withProjectScope('/test-cases/' + encodeURIComponent(id), projectId) +
    (capsuleId === undefined ? '' : '&capsule=' + encodeURIComponent(capsuleId))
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
            <Button
              nativeButton={false}
              render={<Link href={flow ? detailHref : flowHref} />}
              size="sm"
              variant="outline"
            >
              {flow ? 'View steps' : 'View flow'}
            </Button>
            {canEdit && !hasNativeScenarioBindings(testCase) && (
              <>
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
              </>
            )}
          </div>
        )}
      </EntityHeader>
      {!embedded && canEdit && hasNativeScenarioBindings(testCase) && (
        <p className="text-sm text-muted-foreground">
          To edit or duplicate the saved steps, restore linear execution first if a flow is active, then remove any
          named sessions or API clients. Existing run reports and reviewed source are preserved.
        </p>
      )}
      {!embedded && outsideJourneys && !hasNativeScenarioBindings(testCase) && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="outline">Not reviewed</Badge>
          <p>Journeys don’t use this test.</p>
        </div>
      )}
      {!embedded && !canEdit && (
        <p role="status" className="text-sm text-muted-foreground">
          Read-only scenario. Editing is unavailable while Journey ownership or coverage checks prevent changes.
        </p>
      )}
      {!embedded && placements.length > 0 && (
        <section aria-label="Scenario placement" className="space-y-1 text-sm">
          <p className="text-muted-foreground">Module / suite</p>
          <ul className="space-y-1">
            {placements.map(item => (
              <li key={item.href}>
                <Link className="app-focus underline" href={item.href}>
                  {item.module} / {item.suite}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!embedded && capsuleId !== undefined && !lineage && (
        <p>The requested preparation could not be verified for this saved test.</p>
      )}
      {!embedded && lineage && (
        <section aria-label="Journey preparation" className="space-y-1 text-sm">
          <p className="break-all">
            Approved scenario revision <code>{lineage.revisionId}</code>
          </p>
          {lineage.source && (
            <Link
              className="app-focus break-all underline"
              href={
                withProjectScope('/test-runs/' + encodeURIComponent(lineage.source.testRunId), projectId) +
                '#native-source'
              }
            >
              View verified {lineage.source.target} source · {lineage.source.hash}
            </Link>
          )}
        </section>
      )}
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
          <CardTitle className="text-sm">{flow ? 'Test scenario flow' : 'Test steps'}</CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          {flow && hasNativeScenarioBindings(testCase) && (
            <p className="text-sm text-muted-foreground">
              This view lists the saved Actions. Review the native source for the execution order, session and API
              client bindings.
            </p>
          )}
          {flow ? (
            <SavedScenarioFlow steps={steps} projectId={projectId} />
          ) : (
            <TestCaseSteps steps={steps} projectId={projectId} />
          )}
        </CardContent>
      </Card>
      {nativeReview && !embedded && canEdit && (
        <NativeSessionResourceEditor
          key={'native-session:' + testCase.updatedAt.toISOString()}
          projectId={projectId}
          caseId={testCase.id}
          expectedUpdatedAt={testCase.updatedAt.toISOString()}
          configuration={testCase.nativeSessionResourceJson}
          steps={testCase.steps
            .toSorted((a, b) => a.order - b.order)
            .map(s => ({ id: s.id, label: s.label || s.gherkinStep }))}
        />
      )}
      {nativeReview &&
        !embedded &&
        !testCase.collaborationManaged &&
        process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS === '1' && (
          <NativeFlowEditor
            key={'native-flow:' + testCase.updatedAt.toISOString()}
            projectId={projectId}
            caseId={testCase.id}
            expectedUpdatedAt={testCase.updatedAt.toISOString()}
            flowJson={testCase.nativeFlowJson}
            steps={[
              ...testCase.steps.toSorted((a, b) => a.order - b.order).map(s => ({ id: s.id, label: s.label })),
              ...(parseNativeSessionConfiguration(testCase.nativeSessionResourceJson)?.events ?? []).map(e => ({
                id: 'session:' + e.id,
                label: e.operation + ' ' + e.session,
              })),
            ]}
            sessionResources={!!testCase.nativeSessionResourceJson}
          />
        )}
      {/* Native review already verifies independent authoring coverage; pre-Journey cases are intentionally not flagged outside Journeys. */}
      {nativeReview && !embedded && canEdit && !testCase.collaborationManaged && (
        <NativeApiClientResourceEditor
          key={'api-client:' + testCase.updatedAt.toISOString()}
          projectId={projectId}
          caseId={testCase.id}
          expectedUpdatedAt={testCase.updatedAt.toISOString()}
          configuration={testCase.nativeApiClientResourceJson}
        />
      )}
      {nativeReview && !embedded && (
        <NativeSourceReview
          key={'native-source:' + testCase.updatedAt.toISOString()}
          projectId={projectId}
          caseId={testCase.id}
          expectedUpdatedAt={testCase.updatedAt.toISOString()}
          runEnabled={nativeRunEnabled && !testCase.nativeApiClientResourceJson && !testCase.nativeSessionResourceJson}
          independentTargets={process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS === '1'}
          previousRun={previousNativeRun}
        />
      )}
    </div>
  )
}

export default async function TestCaseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ project?: string; view?: string; back?: string; capsule?: string | string[] }>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  if (Array.isArray(query.capsule)) notFound()
  const project = await requireActiveProject(query.project)
  const testCase = await getTestCaseByIdOrThrow(id, project.id).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  const embedded = query.view === journeyArtifactView
  const canEdit = !embedded && (await hasTestCaseEditCoverage(prisma, project.id, testCase.id))
  const outsideJourneys = await isOutsideJourneys(prisma, project.id, { kind: 'TEST_CASE', resourceId: testCase.id })
  const nativeReview =
    process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' &&
    !!project.automationFramework &&
    !embedded &&
    query.view !== 'flow' &&
    canEdit &&
    (await isIndependentNativePreview(prisma, project.id, testCase.id))
  const [locatorNames, actions, suites, lineage, paths] = await Promise.all([
    readLocatorNames(testCase.steps, project.id),
    readSavedActionDisplays(testCase.steps, project.id),
    prisma.testSuite.findMany({
      where: {
        targetProjectId: project.id,
        archivedAt: null,
        id: { in: testCase.testSuiteIds },
        module: { targetProjectId: project.id, archivedAt: null },
      },
      select: { id: true, name: true, module: { select: { id: true, name: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    embedded || outsideJourneys ? null : readSavedScenarioLineage(project.id, testCase, query.capsule),
    readModulePaths(prisma, project.id),
  ])
  const steps = testCase.steps
    .toSorted((left, right) => left.order - right.order)
    .map((step, index) => {
      const action = actions[step.id] ?? null
      return {
        id: step.id,
        approvedStepId: lineage?.approvedSteps[index],
        label: safeActionText(step.label, action),
        words: safeActionText(nameLocatorsInText(step.gherkinStep, locatorNames), action),
        action,
      }
    })
  const placements = suites.map(suite => ({
    module: paths.get(suite.module.id) ?? suite.module.name,
    suite: suite.name,
    href: authoringHref(project.id, {
      module: suite.module.id,
      suite: suite.id,
      q: testCase.title,
      preview: testCase.id,
    }),
  }))
  return (
    <TestCaseDetails
      testCase={testCase}
      steps={steps}
      placements={placements}
      lineage={lineage}
      capsuleId={query.capsule}
      flow={!embedded && query.view === 'flow'}
      projectId={project.id}
      embedded={embedded}
      canEdit={canEdit}
      outsideJourneys={outsideJourneys}
      nativeReview={nativeReview}
      nativeRunEnabled={!!process.env.APPRAISE_NATIVE_FIXTURE_ORIGIN}
      previousNativeRun={nativeReview ? await readLatestNativeQualification(prisma, project.id, testCase.id) : null}
      back={authoringReturnTo(query.back, project.id)}
    />
  )
}
