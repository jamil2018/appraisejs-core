import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { formatRunName, preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import { testRunFormOpts } from '@/constants/form-opts/test-run-form-opts'
import { EntityHeader } from '@/components/data-state/entity-screen'
import AuthoringLoadError from '@/components/data-state/authoring-load-error'
import { createTestRunAction } from '@/actions/test-run/test-run-actions'
import type { TestRun } from '@/constants/form-opts/test-run-form-opts'
import TestRunForm from '../test-run-form'
import { requireActiveProject } from '@/lib/active-project'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { requireExecutionModule } from '@/services/module/module-execution-scope'
import { Metadata } from 'next'

import { loadCreateTestRunPageData } from '../create-test-run-page-data'

export const metadata: Metadata = {
  title: 'Create run',
  description: 'Create a new test run to execute your selected suites or tagged tests',
}

const CreateTestRun = async ({
  searchParams,
}: { searchParams?: Promise<{ project?: string; module?: string }> } = {}) => {
  const query = await searchParams
  const project = await requireActiveProject(query?.project)
  const selectedModule = await requireExecutionModule(project.id, query?.module)
  const back = moduleExecutionHref('/test-runs', project.id, selectedModule?.id)
  const [pageData, defaults] = await Promise.all([
    loadCreateTestRunPageData(project.id),
    readEffectiveDefaults(project.id),
  ])

  async function createScopedRun(previous: unknown, value: TestRun) {
    'use server'
    return createTestRunAction(
      previous,
      value,
      undefined,
      selectedModule && { projectId: project.id, moduleId: selectedModule.id },
    )
  }

  if (pageData.status === 'error') {
    return (
      <AuthoringLoadError title="Create run" listHref={back} listLabel="Back to test runs" message={pageData.message} />
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader
        title={selectedModule ? `Create a run for ${selectedModule.name}` : 'Create run'}
        context={project.displayName}
        description={
          selectedModule
            ? 'Choose suites and an environment for this run.'
            : 'Choose suites or tagged tests and an environment for this run.'
        }
        back={{ href: back, label: selectedModule ? 'Back to module runs' : 'Back to project runs' }}
      />
      <TestRunForm
        key={project.id}
        projectId={project.id}
        nativeReview={process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'}
        independentTargetReview={process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS === '1'}
        initialSelection={defaults.selection}
        defaultValues={{
          ...testRunFormOpts.defaultValues,
          name: formatRunName(defaults.runNamePattern, project.displayName),
          environmentId: preferredEnvironment(pageData.environments, defaults) ?? '',
          browserEngine:
            process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
              ? 'CHROMIUM'
              : (defaults.browser ?? testRunFormOpts.defaultValues.browserEngine),
        }}
        moduleId={selectedModule?.id}
        testSuites={
          selectedModule
            ? pageData.testSuites.filter(
                suite => suite.moduleId === selectedModule.id && suite.targetProjectId === project.id,
              )
            : pageData.testSuites
        }
        environments={pageData.environments}
        tags={pageData.tags}
        onSubmitAction={selectedModule ? createScopedRun : createTestRunAction}
        successTitle="Test Run Created"
        successMessage="The test run has been created successfully"
      />
    </div>
  )
}

export default CreateTestRun
