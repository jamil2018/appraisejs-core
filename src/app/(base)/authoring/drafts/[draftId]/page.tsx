import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { authoringHref } from '@/lib/authoring-location'
import { getScenarioDraft } from '@/services/authoring/scenario-draft-service'
import { listAuthoringModules } from '@/services/authoring/authoring-browser'
import { createTagAction } from '@/actions/tags/tag-actions'
import { createTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { listReferencedStepDefinitionOptionsAction } from '@/actions/step-definition/step-definition-actions'
import PageHeader from '@/components/typography/page-header'
import type { NodeOrderMap } from '@/types/diagram/diagram'
import TestCaseForm from '../../../test-cases/test-case-form'
import {
  getTestCaseFormRouteResources,
  getTestCaseRouteLoadError,
  loadTestCaseFormResourceResponses,
} from '../../../test-cases/test-case-route-resource-helpers'

export default async function ScenarioDraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ draftId: string }>
  searchParams: Promise<{ suite?: string; module?: string }>
}) {
  const [project, { draftId }, query] = await Promise.all([requireActiveProjectForMutation(), params, searchParams])
  const draft = draftId === 'new' ? null : await getScenarioDraft(project.id, draftId)
  if (draftId !== 'new' && !draft) notFound()
  if (draft && query.suite && query.suite !== draft.suiteId) notFound()
  const requestedSuite = draft?.suiteId ?? query.suite
  const modules = await listAuthoringModules(project.id)
  const suiteModule = modules.find(module => module.suites.some(suite => suite.id === requestedSuite))
  const selectedModule = query.module ? modules.find(module => module.id === query.module) : suiteModule
  if (query.module && (!selectedModule || (requestedSuite && suiteModule?.id !== selectedModule.id))) notFound()
  const selectedSuite = selectedModule?.suites.find(suite => suite.id === requestedSuite)
  if (!draft && requestedSuite && !selectedSuite) notFound()
  const back = authoringHref(project.id, { suite: selectedSuite?.id, module: query.module })
  const details = draft?.content
  const heading = details?.title ?? 'New guided scenario draft'
  if (draft?.publication) {
    const { caseId, version } = draft.publication
    return (
      <div className="space-y-4">
        <Link href={back} className="app-focus inline-block text-sm text-info underline">
          {selectedSuite ? 'Back to suite' : 'Back to Authoring'}
        </Link>
        <PageHeader>{heading}</PageHeader>
        <p className="text-sm font-medium">Published · version {version}</p>
        {caseId ? (
          <Link
            href={withProjectScope('/test-cases/' + encodeURIComponent(caseId), project.id)}
            className="app-focus inline-block text-sm text-info underline"
          >
            Open published scenario
          </Link>
        ) : (
          <p role="status">The published scenario is no longer available in this project.</p>
        )}
      </div>
    )
  }
  const steps = details?.steps ?? []
  const defaultNodesOrder: NodeOrderMap = Object.fromEntries(steps.map(step => [step.nodeId, step]))
  const responses = await loadTestCaseFormResourceResponses()
  const definitions = await listReferencedStepDefinitionOptionsAction(steps.map(step => step.invocation.step))
  const resources = getTestCaseFormRouteResources({ ...responses, editorDefinitionsResponse: definitions })
  const loadError = getTestCaseRouteLoadError([...Object.values(responses), definitions])
  const moduleNames = new Map(modules.map(module => [module.id, module.label]))
  const availableSuites = resources.testSuites
    .filter(suite => {
      if (requestedSuite) return suite.id === selectedSuite?.id
      return selectedModule ? suite.moduleId === selectedModule.id : moduleNames.has(suite.moduleId)
    })
    .map(suite => ({ ...suite, name: moduleNames.get(suite.moduleId) + ' / ' + suite.name }))

  return (
    <div className="space-y-4">
      <Link href={back} className="app-focus inline-block text-sm text-info underline">
        {selectedSuite ? 'Back to suite' : 'Back to Authoring'}
      </Link>
      <PageHeader>{heading}</PageHeader>
      <div className="space-y-1">
        <p className="text-sm font-medium">Draft / Not runnable</p>
        {selectedModule && selectedSuite && (
          <p>
            {selectedModule.label} / {selectedSuite.name}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Publishing to a suite requires verified shared-resource coverage.
        </p>
      </div>
      {requestedSuite && !selectedSuite ? (
        <p role="status">The intended suite is unavailable. This draft remains saved in Authoring.</p>
      ) : loadError ? (
        <p role="alert">{loadError}</p>
      ) : (
        <TestCaseForm
          key={draft?.id ?? requestedSuite ?? selectedModule?.id ?? 'new'}
          {...resources}
          testSuites={availableSuites}
          defaultNodesOrder={defaultNodesOrder}
          defaultTitle={details?.title}
          defaultDescription={details?.description}
          defaultTestSuiteIds={requestedSuite ? [requestedSuite] : undefined}
          defaultTagIds={details?.tagIds}
          defaultFlowBlocks={details?.flowBlocks}
          draftEditing={{
            projectId: project.id,
            moduleId: selectedModule?.id,
            suiteId: requestedSuite,
            record: draft ? { id: draft.id, version: draft.version } : undefined,
          }}
          onCreateTagAction={createTagAction}
          onCreateTestSuiteAction={createTestSuiteAction}
        />
      )}
    </div>
  )
}
