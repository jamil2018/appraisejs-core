import { hasNativeScenarioBindings } from '@/lib/engine-native/native-scenario-bindings'
import { readPersonalDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import Link from 'next/link'
import { randomUUID } from 'node:crypto'
import { notFound } from 'next/navigation'
import { BackLink } from '@/components/navigation/back-link'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { authoringHref, withAuthoringReturn } from '@/lib/authoring-location'
import { readEditorHandoff } from '@/services/conversation/editor-handoff'
import { getScenarioDraft } from '@/services/authoring/scenario-draft-service'
import { listAuthoringModules } from '@/services/authoring/authoring-browser'
import { createTagAction } from '@/actions/tags/tag-actions'
import { createTestSuiteAction } from '@/actions/test-suite/test-suite-actions'
import { listReferencedStepDefinitionOptionsAction } from '@/actions/step-definition/step-definition-actions'
import PageHeader from '@/components/typography/page-header'
import { scenarioDraftContentSchema } from '@/lib/authoring-scenario-draft'
import prisma from '@/config/db-config'
import { hasTestCaseEditCoverage } from '@/services/coordinator/quality-journey-shared-resource-guard-service'
import { getTestCaseByIdOrThrow } from '@/services/test-case/test-case-service'
import { ServiceError } from '@/services/shared/errors'
import { isSharedResourceId } from '@/lib/quality-journey/shared-resource-contract'
import {
  buildFlowBlocksFromTestCaseRows,
  buildNodeOrderFromTestCaseSteps,
} from '../../../test-cases/editable-test-case-builders'
import type { NodeOrderMap } from '@/types/diagram/diagram'
import TestCaseForm from '../../../test-cases/test-case-form'
import {
  getTestCaseFormRouteResources,
  getTestCaseRouteLoadError,
  loadTestCaseFormResourceResponses,
} from '../../../test-cases/test-case-route-resource-helpers'

async function loadScenarioCopy(projectId: string, scenarioId: string, suiteId?: string) {
  if (!isSharedResourceId(scenarioId)) notFound()
  const source = await getTestCaseByIdOrThrow(scenarioId, projectId).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  if (suiteId && !source.testSuiteIds.includes(suiteId)) notFound()
  const canReadAssociations = await hasTestCaseEditCoverage(prisma, projectId, source.id)
  if (!canReadAssociations || hasNativeScenarioBindings(source)) return null
  // Relational locator attachments from older scenarios cannot be represented by draft step parameters.
  if (source.steps.some(step => step.parameters.some(parameter => parameter.locatorId))) return null
  try {
    const steps = Object.values(buildNodeOrderFromTestCaseSteps(source.steps))
    if (steps.length !== source.steps.length) return null
    return scenarioDraftContentSchema.parse({
      title: 'Copy of ' + source.title.slice(0, 152),
      description: source.description,
      tagIds: source.tagIds,
      steps,
      flowBlocks: buildFlowBlocksFromTestCaseRows(source.flowBlocks).map(block => ({ ...block, id: randomUUID() })),
    })
  } catch {
    return null
  }
}

export const metadata = { title: 'Scenario draft' }

export default async function ScenarioDraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ draftId: string }>
  searchParams: Promise<{ suite?: string; module?: string; fromScenario?: string; fromChat?: string; offer?: string }>
}) {
  const [project, { draftId }, query] = await Promise.all([requireActiveProjectForMutation(), params, searchParams])
  if (query.fromScenario !== undefined && draftId !== 'new') notFound()
  const hasOffer = query.fromChat !== undefined || query.offer !== undefined
  if (hasOffer && (draftId !== 'new' || query.fromScenario !== undefined)) notFound()
  const suggestion = await readEditorHandoff(project.id, 'scenario', query.fromChat, query.offer).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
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
  const copy =
    query.fromScenario !== undefined
      ? await loadScenarioCopy(project.id, query.fromScenario, requestedSuite)
      : undefined
  const details =
    draft?.content ??
    copy ??
    (suggestion &&
      scenarioDraftContentSchema.parse({
        title: suggestion.title,
        description: suggestion.description,
      }))
  const heading = details?.title ?? (query.fromScenario ? 'Duplicate scenario' : 'New guided scenario draft')
  if (copy === null) {
    return (
      <div className="space-y-3">
        <PageHeader className="[overflow-wrap:anywhere]">{heading}</PageHeader>
        <p role="alert">
          AppraiseJS could not verify that this scenario’s step and resource references can be copied into a draft.
        </p>
        <BackLink href={back}>Back to Authoring</BackLink>
      </div>
    )
  }
  if (draft?.publication) {
    const { caseId, version } = draft.publication
    return (
      <div className="space-y-4">
        <BackLink href={back}>{selectedSuite ? 'Back to suite' : 'Back to Authoring'}</BackLink>
        <PageHeader className="[overflow-wrap:anywhere]">{heading}</PageHeader>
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
      <BackLink href={back}>{selectedSuite ? 'Back to suite' : 'Back to Authoring'}</BackLink>
      <PageHeader className="[overflow-wrap:anywhere]">{heading}</PageHeader>
      <div className="space-y-1 [overflow-wrap:anywhere]">
        <p className="text-sm font-medium">Draft · Not runnable</p>
        {selectedModule && selectedSuite && (
          <p>
            {selectedModule.label} / {selectedSuite.name}
          </p>
        )}
        <p className="text-sm text-muted-foreground">This scenario can run after it is published to a suite.</p>
      </div>
      {query.fromScenario === undefined && draftId === 'new' && (
        <Link
          href={withAuthoringReturn(withProjectScope('/test-cases/create-from-template', project.id), back)}
          className="app-focus inline-block text-sm text-info underline"
        >
          Use an existing scenario template
        </Link>
      )}
      {requestedSuite && !selectedSuite ? (
        <p role="status">The intended suite is unavailable. This draft remains saved in Authoring.</p>
      ) : loadError ? (
        <p role="alert">{loadError}</p>
      ) : (
        <TestCaseForm
          nativeFixtureProjectId={
            process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1' && project.automationFramework ? project.id : undefined
          }
          initialAuthoringView={(await readPersonalDefaults()).scenarioEditor}
          key={draft?.id ?? requestedSuite ?? selectedModule?.id ?? query.offer ?? 'new'}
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
