'use client'

import { TestRunResult } from '@prisma/client'
import Link from 'next/link'

import type { TestRunDetailsData } from '@/components/test-run/test-run-details-helpers'
import { useLiveTestRun } from '@/components/test-run/test-run-live-provider'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { AI_PROVIDERS_PATH, withProjectScope } from '@/lib/project-scope'

/** Setup is offered only once the first test has passed. */
export function FirstTestNextSteps({ initialTestRun }: { initialTestRun: TestRunDetailsData }) {
  const testRun = useLiveTestRun(initialTestRun)
  const testCase = testRun.testCases[0]
  if (testRun.result !== TestRunResult.PASSED || !testCase) return null
  const href = (path: string) => withProjectScope(path, testRun.targetProjectId)

  return (
    <Card>
      <CardHeader className="p-4">
        <CardTitle className="text-base">Your first test passed</CardTitle>
        <CardDescription className="max-w-prose">
          It’s saved in this project, and you can edit it until you start your first Journey. To have AI plan and write
          more tests from a short brief, connect a provider and start one.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2 p-4 pt-0">
        <Button nativeButton={false} render={<Link href={href(AI_PROVIDERS_PATH)} />}>
          Connect an AI provider
        </Button>
        <Button nativeButton={false} variant="outline" render={<Link href={href('/quality-journeys/new')} />}>
          Start a Quality Journey
        </Button>
        <Button
          nativeButton={false}
          variant="ghost"
          render={<Link href={href(`/test-cases/modify/${testCase.testCaseId}`)} />}
        >
          Edit this test
        </Button>
      </CardContent>
    </Card>
  )
}
