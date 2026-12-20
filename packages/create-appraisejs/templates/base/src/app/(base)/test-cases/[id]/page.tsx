import Link from 'next/link'
import { notFound } from 'next/navigation'

import { EntityHeader } from '@/components/data-state/entity-screen'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { authoringReturnTo, scenarioDraftHref, withAuthoringReturn } from '@/lib/authoring-location'
import { requireActiveProject } from '@/lib/active-project'
import { journeyArtifactView } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import { getTestCaseByIdOrThrow } from '@/services/test-case/test-case-service'
import prisma from '@/config/db-config'
import { canOpenManualCaseEditor } from '@/services/test-case/manual-authoring-proof'
import { hasTestCaseEditCoverage } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { ServiceError } from '@/services/shared/errors'
import { listReferencedStepDefinitionOptionsAction } from '@/actions/step-definition/step-definition-actions'
import { flowStepDisplay } from '@/components/diagram/flow-step-display'
import type { StepDefinitionOption } from '@/types/step-definition-option'
import { stepInvocationSchema } from '../../../../../packages/cucumber-runtime/src/step-definitions/invocation-contracts.ts'

export const metadata = { title: 'Test Case' }

type TestCase = Awaited<ReturnType<typeof getTestCaseByIdOrThrow>>

type DisplayStep = Pick<TestCase['steps'][number], 'id' | 'label' | 'order' | 'gherkinStep'>

function TestCaseSteps({ steps }: { steps: DisplayStep[] }) {
  if (!steps.length)
    return <p className="text-sm text-muted-foreground">No steps have been saved for this test case.</p>
  return (
    <ol className="space-y-2">
      {steps
        .toSorted((left, right) => left.order - right.order)
        .map((step, index) => (
          <li key={step.id} className="flex gap-3 rounded-lg border border-border p-3 text-sm">
            <span className="text-muted-foreground">{index + 1}</span>
            <div className="min-w-0">
              {step.label && <p className="font-medium">{step.label}</p>}
              <p className="whitespace-pre-wrap text-muted-foreground">{step.gherkinStep}</p>
            </div>
          </li>
        ))}
    </ol>
  )
}

function TestCaseDetails({
  testCase,
  projectId,
  embedded,
  canEdit,
  back,
  displaySteps,
}: {
  testCase: TestCase
  projectId: string
  embedded: boolean
  canEdit: boolean
  back?: string
  displaySteps: DisplayStep[]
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
                label: back ? 'Back to Authoring' : 'Back to test cases',
              }
        }
      >
        {!embedded && canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button
              nativeButton={false}
              render={<Link href={back ? withAuthoringReturn(editor, back) : editor} />}
              size="sm"
              variant="outline"
            >
              Edit test case
            </Button>
            <Button nativeButton={false} render={<Link href={duplicate} />} size="sm" variant="outline">
              Duplicate as draft
            </Button>
          </div>
        )}
      </EntityHeader>
      {!embedded && !canEdit && (
        <p role="status" className="text-sm text-muted-foreground">
          Editing is unavailable because the required coverage and association checks could not be verified for this
          scenario.
        </p>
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
          <CardTitle className="text-sm">Test steps</CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          <TestCaseSteps steps={displaySteps} />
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
  const canEdit =
    !embedded &&
    ((await hasTestCaseEditCoverage(prisma, project.id, testCase.id)) ||
      (await canOpenManualCaseEditor(prisma, project.id, testCase.id)))
  const invocations = testCase.steps.map(step => {
    try {
      const parsed = stepInvocationSchema.safeParse(JSON.parse(step.invocationJson))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  })
  const references = invocations.flatMap(invocation => (invocation ? [invocation.step] : []))
  const definitionsResponse = references.length ? await listReferencedStepDefinitionOptionsAction(references) : null
  const definitions =
    definitionsResponse?.success && Array.isArray(definitionsResponse.data)
      ? (definitionsResponse.data as StepDefinitionOption[])
      : []
  const locatorIds = invocations.flatMap(invocation => {
    if (!invocation) return []
    const definition = definitions.find(
      candidate =>
        candidate.reference.id === invocation.step.id &&
        candidate.reference.version === invocation.step.version &&
        candidate.reference.definitionHash === invocation.step.definitionHash,
    )
    return (
      definition?.inputs.flatMap(input => {
        const value = invocation.inputs[input.name]
        return input.type === 'locator' && typeof value === 'string' ? [value] : []
      }) ?? []
    )
  })
  const locators = locatorIds.length
    ? await prisma.locator.findMany({
        where: { id: { in: [...new Set(locatorIds)] }, targetProjectId: project.id, archivedAt: null },
        select: { id: true, name: true },
      })
    : []
  const locatorNames = new Map(locators.map(locator => [locator.id, locator.name]))
  const displaySteps = testCase.steps.map((step, index) => ({
    ...step,
    gherkinStep: invocations[index]
      ? (flowStepDisplay(
          { node: { gherkinStep: step.gherkinStep, invocation: invocations[index] } },
          definitions,
          locatorNames,
        ).gherkinStep ?? step.gherkinStep)
      : step.gherkinStep,
  }))
  return (
    <TestCaseDetails
      testCase={testCase}
      projectId={project.id}
      embedded={embedded}
      canEdit={canEdit}
      back={authoringReturnTo(query.back, project.id)}
      displaySteps={displaySteps}
    />
  )
}
