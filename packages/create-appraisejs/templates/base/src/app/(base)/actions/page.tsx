import type { Metadata } from 'next'
import Link from 'next/link'
import { Plus } from 'lucide-react'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

import {
  listReadyStepDefinitionOptionsAction,
  listStepDefinitionDraftsAction,
} from '@/actions/step-definition/step-definition-actions'
import { CollectionEmpty, CollectionHeader } from '@/components/data-state/collection-layout'
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Button } from '@/components/ui/button'
import type { StepDefinitionDraftSummary, StepDefinitionOption } from '@/types/step-definition-option'

import { StepDefinitionRegistry } from './step-definition-registry'

export const metadata: Metadata = {
  title: 'Actions',
  description: 'Browse the things AppraiseJS can do in your app and make your own.',
}

type CatalogQuery = { step?: string; version?: string; reference?: string; project?: string }
function selection(params: CatalogQuery = {}, definitions: StepDefinitionOption[]) {
  const reviewing = params.step !== undefined || params.version !== undefined || params.reference !== undefined
  const selected = reviewing
    ? definitions.find(
        ({ reference }) =>
          reference.id === params.step &&
          reference.version === params.version &&
          reference.definitionHash === params.reference,
      )
    : undefined
  return { reviewing, selected }
}

export default async function StepDefinitionsPage({
  searchParams,
}: {
  searchParams?: Promise<CatalogQuery>
} = {}) {
  const params = await searchParams
  const project = await requireActiveProject(params?.project)
  const catalog = await loadCatalog()
  if ('error' in catalog)
    return (
      <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
        Unable to load actions: {catalog.error}
      </div>
    )
  const { definitions, drafts } = catalog
  return <ActionsCatalog definitions={definitions} drafts={drafts} params={params} projectId={project.id} />
}

async function loadCatalog() {
  const [response, draftResponse] = await Promise.all([
    listReadyStepDefinitionOptionsAction(),
    listStepDefinitionDraftsAction(),
  ])

  if (response.status !== 200 || draftResponse.status !== 200) {
    return { error: response.error ?? draftResponse.error ?? 'Try again in a moment.' }
  }

  const definitions = (response.data ?? []) as StepDefinitionOption[]
  const drafts = (draftResponse.data ?? []) as StepDefinitionDraftSummary[]

  return { definitions, drafts }
}
function ActionsCatalog({
  definitions,
  drafts,
  params,
  projectId,
}: {
  definitions: StepDefinitionOption[]
  drafts: StepDefinitionDraftSummary[]
  params?: CatalogQuery
  projectId: string
}) {
  const empty = definitions.length === 0 && drafts.length === 0
  const { reviewing, selected } = selection(params, definitions)
  const createHref = withProjectScope('/actions/create', projectId)

  return (
    <div className="space-y-4">
      <div>
        <CollectionHeader title="Actions">
          <Button render={<Link href={createHref} />} nativeButton={false} className="rounded-xl">
            <Plus aria-hidden="true" /> Create action
          </Button>
        </CollectionHeader>
        <HeaderSubtitle>Browse reusable test functions or create your own.</HeaderSubtitle>
      </div>
      {reviewing && !selected && <p role="alert">That version is no longer available. Choose a current one.</p>}
      {empty ? (
        <CollectionEmpty title="No actions yet" />
      ) : (
        <StepDefinitionRegistry
          key={selected ? `${selected.reference.id}@${selected.reference.version}` : undefined}
          definitions={definitions}
          drafts={drafts}
          selected={selected}
          projectId={projectId}
        />
      )}
    </div>
  )
}
