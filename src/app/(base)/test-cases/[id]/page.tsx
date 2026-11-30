import Link from 'next/link'
import { notFound } from 'next/navigation'

import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { requireActiveProject } from '@/lib/active-project'
import { journeyArtifactView } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import { getTestCaseByIdOrThrow } from '@/services/test-case/test-case-service'
import { ServiceError } from '@/services/shared/errors'

export const metadata = { title: 'Test Case | AppraiseJS' }

type TestCase = Awaited<ReturnType<typeof getTestCaseByIdOrThrow>>

function TestCaseSteps({ steps }: { steps: TestCase['steps'] }) {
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
}: {
  testCase: TestCase
  projectId: string
  embedded: boolean
}) {
  const id = testCase.id

  return (
    <div className="space-y-4">
      {!embedded && (
        <Button
          nativeButton={false}
          render={<Link href={withProjectScope('/test-cases', projectId)} />}
          size="sm"
          variant="ghost"
        >
          Back to test cases
        </Button>
      )}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <p className="text-sm text-muted-foreground">Test case</p>
          <PageHeader className="break-words">{testCase.title}</PageHeader>
        </div>
        {!embedded && (
          <Button
            nativeButton={false}
            render={<Link href={withProjectScope(`/test-cases/modify/${encodeURIComponent(id)}`, projectId)} />}
            size="sm"
            variant="outline"
          >
            Edit test case
          </Button>
        )}
      </header>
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
          <TestCaseSteps steps={testCase.steps} />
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
  searchParams: Promise<{ project?: string; view?: string }>
}) {
  const [{ id }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query.project)
  const testCase = await getTestCaseByIdOrThrow(id, project.id).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  return <TestCaseDetails testCase={testCase} projectId={project.id} embedded={query.view === journeyArtifactView} />
}
