import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import React from 'react'
import Link from 'next/link'
import { scenarioDraftHref } from '@/lib/authoring-location'
import TestCaseForm from '../test-case-form'
import { createTestCaseAction } from '@/actions/test-case/test-case-actions'
import { createTagAction } from '@/actions/tags/tag-actions'
import { createTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { Metadata } from 'next'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

import {
  getTestCaseFormRouteResources,
  getTestCaseRouteLoadError,
  loadTestCaseFormResourceResponses,
} from '../test-case-route-resource-helpers'

export const metadata: Metadata = {
  title: 'Create scenario manually',
  description: 'Create a new test from scratch to execute against your application',
}

const CreateTestCase = async () => {
  const project = await requireActiveProjectForMutation()
  const resourceResponses = await loadTestCaseFormResourceResponses()
  const loadError = getTestCaseRouteLoadError(Object.values(resourceResponses))

  if (loadError) {
    return (
      <AuthoringLoadError
        title="Create scenario manually"
        listHref="/test-cases"
        listLabel="Back to test scenarios"
        message={loadError}
      />
    )
  }

  const resources = getTestCaseFormRouteResources(resourceResponses)

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <PageHeader>Create scenario manually</PageHeader>
        <Button variant="outline" nativeButton={false} render={<Link href={scenarioDraftHref(project.id, 'new')} />}>
          New guided draft
        </Button>
      </div>
      <TestCaseForm
        nativeFixtureProjectId={
          process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && project.automationFramework ? project.id : undefined
        }
        initialAuthoringView={(await readPersonalDefaults()).scenarioEditor}
        defaultNodesOrder={{}}
        {...resources}
        onSubmitAction={createTestCaseAction}
        returnPath={withProjectScope('/test-cases', project.id)}
        onCreateTestSuiteAction={createTestSuiteAction}
        onCreateTagAction={createTagAction}
      />
    </div>
  )
}

export default CreateTestCase
