import type { Metadata } from 'next'
import Link from 'next/link'
import { Plus } from 'lucide-react'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

import {
  listReadyStepDefinitionOptionsAction,
  listStepDefinitionDraftsAction,
} from '@/actions/step-definition/step-definition-actions'
import { CollectionEmpty, CollectionHeader } from '@/components/data-state/collection-layout'
import { Button } from '@/components/ui/button'
import type { StepDefinitionDraftSummary, StepDefinitionOption } from '@/types/step-definition-option'

import { StepDefinitionRegistry } from './step-definition-registry'

export const metadata: Metadata = {
  title: 'Step Definitions',
  description: 'Browse ready reusable Step Definitions and their exact invocation contracts.',
}

export default async function StepDefinitionsPage({
  searchParams,
}: {
  searchParams?: Promise<{ step?: string; version?: string; reference?: string }>
} = {}) {
  const params = await searchParams
  const reviewing = params?.step !== undefined || params?.version !== undefined || params?.reference !== undefined
  const [project, response, draftResponse] = await Promise.all([
    reviewing ? requireActiveProjectForMutation() : Promise.resolve(undefined),
    listReadyStepDefinitionOptionsAction(),
    listStepDefinitionDraftsAction(),
  ])

  if (response.status !== 200 || draftResponse.status !== 200) {
    return (
      <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
        Unable to load Step Definitions: {response.error ?? draftResponse.error ?? 'Unknown registry error.'}
      </div>
    )
  }

  const definitions = (response.data ?? []) as StepDefinitionOption[]
  const drafts = (draftResponse.data ?? []) as StepDefinitionDraftSummary[]

  const empty = definitions.length === 0 && drafts.length === 0
  const selected = reviewing
    ? definitions.find(
        row =>
          row.reference.id === params?.step &&
          row.reference.version === params.version &&
          row.reference.definitionHash === params.reference,
      )
    : undefined
  const createHref = project ? withProjectScope('/step-definitions/create', project.id) : '/step-definitions/create'

  return (
    <div className="space-y-4">
      <CollectionHeader title="Step Definitions">
        <Button render={<Link href={createHref} />} nativeButton={false} className="rounded-xl">
          <Plus aria-hidden="true" /> Create Step Definition
        </Button>
      </CollectionHeader>
      {reviewing && !selected && (
        <p role="alert">The requested exact version is no longer available for review. Choose a current version.</p>
      )}
      {empty ? (
        <CollectionEmpty title="No ready Step Definitions found" />
      ) : (
        <StepDefinitionRegistry
          key={selected ? `${selected.reference.id}@${selected.reference.version}` : undefined}
          definitions={definitions}
          drafts={drafts}
          selected={selected}
          projectId={project?.id}
        />
      )}
    </div>
  )
}
