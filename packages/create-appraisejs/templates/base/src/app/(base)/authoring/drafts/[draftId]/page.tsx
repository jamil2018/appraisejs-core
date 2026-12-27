import Link from 'next/link'
import { randomUUID } from 'node:crypto'
import { notFound } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { authoringHref, withAuthoringReturn } from '@/lib/authoring-location'
import { readEditorHandoff } from '@/services/conversation/editor-handoff'
import { getScenarioDraft, reviewManualScenarioDraft } from '@/services/authoring/scenario-draft-service'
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
import { PublishScenarioDraftReview } from './publish-scenario-draft-review'

async function loadScenarioCopy(projectId: string, scenarioId: string, suiteId?: string) {
  if (!isSharedResourceId(scenarioId)) notFound()
  const source = await getTestCaseByIdOrThrow(scenarioId, projectId).catch(error => {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
    throw error
  })
  if (suiteId && !source.testSuiteIds.includes(suiteId)) notFound()
  const canReadAssociations = await hasTestCaseEditCoverage(prisma, projectId, source.id)
  if (!canReadAssociations) return null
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
  searchParams: Promise<{
    suite?: string
    module?: string
    fromScenario?: string
    fromChat?: string
    offer?: string
    review?: string
  }>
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
        <Link href={back} className="app-focus inline-block text-sm text-info underline">
          Back to Authoring
        </Link>
      </div>
    )
  }
  if (draft?.publication) {
    const { caseId, version } = draft.publication
    return (
      <div className="space-y-4">
        <Link href={back} className="app-focus inline-block text-sm text-info underline">
          {selectedSuite ? 'Back to suite' : 'Back to Authoring'}
        </Link>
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
  if (draft && query.review === '1') {
    const review = selectedSuite
      ? await reviewManualScenarioDraft(project.id, draft.id).catch(error => {
          if (error instanceof ServiceError && (error.code === 'CONFLICT' || error.code === 'NOT_FOUND')) return null
          throw error
        })
      : null
    if (!review) {
      return (
        <div className="space-y-3">
          <PageHeader>Saved review unavailable</PageHeader>
          <p role="status">
            The saved draft or its intended suite changed. Reload the draft before reviewing it again.
          </p>
          <Link
            href={withProjectScope('/authoring/drafts/' + encodeURIComponent(draft.id), project.id)}
            className="app-focus inline-block text-sm text-info underline"
          >
            Return to saved draft
          </Link>
        </div>
      )
    }
    return (
      <div className="space-y-4">
        <Link
          href={withProjectScope('/authoring/drafts/' + encodeURIComponent(draft.id), project.id)}
          className="app-focus inline-block text-sm text-info underline"
        >
          Back to draft editor
        </Link>
        <PageHeader>Review saved scenario</PageHeader>
        <p className="text-sm text-muted-foreground">
          Review version {review.selection.draftVersion} as saved. Editor changes must be saved before they can appear
          here.
        </p>
        <section aria-label="Saved scenario review" className="app-subtle-surface space-y-3 rounded-xl border p-4">
          <div>
            <h2 className="font-semibold">{review.content.title}</h2>
            <p className="text-sm">{review.content.description || 'No description'}</p>
          </div>
          <p className="text-sm">
            Suite: {review.suite.module.name} / {review.suite.name}
          </p>
          <p className="text-sm">
            {review.content.tagIds.length} tags · {review.content.steps.length} steps ·{' '}
            {review.content.flowBlocks.length} groups
          </p>
          {review.content.tagIds.length > 0 && (
            <p className="break-all text-xs">Tag references: {review.content.tagIds.join(', ')}</p>
          )}
          <ol className="space-y-2">
            {review.content.steps
              .toSorted((a, b) => a.order - b.order)
              .map(step => (
                <li key={step.nodeId} className="rounded-lg border p-3 text-sm">
                  <p className="font-medium">{step.label}</p>
                  <p>{step.gherkinStep}</p>
                  <p className="break-all text-xs text-muted-foreground">
                    Definition: {step.invocation.step.id} · {step.invocation.step.version}
                  </p>
                  <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all text-xs">
                    {JSON.stringify({ inputs: step.invocation.inputs, parameters: step.parameters }, null, 2)}
                  </pre>
                </li>
              ))}
          </ol>
          {review.content.flowBlocks.map(block => (
            <p key={block.id} className="text-xs">
              Group: {block.name} · {block.nodeIds.length} steps
            </p>
          ))}
          <details className="text-xs">
            <summary className="app-focus cursor-pointer">Exact saved content</summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all">
              {JSON.stringify(review.content, null, 2)}
            </pre>
          </details>
        </section>
        <PublishScenarioDraftReview
          key={review.reviewHash}
          selection={review.selection}
          reviewHash={review.reviewHash}
          canPublish={review.content.steps.length > 0}
        />
      </div>
    )
  }
  const steps = details?.steps ?? []
  const defaultNodesOrder: NodeOrderMap = Object.fromEntries(steps.map(step => [step.nodeId, step]))
  const [responses, definitions] = await Promise.all([
    loadTestCaseFormResourceResponses(project.id),
    listReferencedStepDefinitionOptionsAction(steps.map(step => step.invocation.step)),
  ])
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
      {draft && selectedSuite && (
        <Link
          href={withProjectScope('/authoring/drafts/' + encodeURIComponent(draft.id) + '?review=1', project.id)}
          className="app-focus inline-block text-sm text-info underline"
        >
          Review saved draft for publication
        </Link>
      )}
      {query.fromScenario === undefined && draftId === 'new' && (
        <Link
          href={withAuthoringReturn(withProjectScope('/test-cases/create-from-template', project.id), back)}
          className="app-focus inline-block text-sm text-info underline"
        >
          Use an existing case template
        </Link>
      )}
      {requestedSuite && !selectedSuite ? (
        <p role="status">The intended suite is unavailable. This draft remains saved in Authoring.</p>
      ) : loadError ? (
        <p role="alert">{loadError}</p>
      ) : (
        <TestCaseForm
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
