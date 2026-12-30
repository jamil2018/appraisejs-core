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
import HeaderSubtitle from '@/components/typography/page-header-subtitle'
import { Button } from '@/components/ui/button'
import type { StepDefinitionDraftSummary, StepDefinitionOption } from '@/types/step-definition-option'

import { StepDefinitionRegistry } from './step-definition-registry'

export const metadata: Metadata = {
  title: 'Actions',
  description: 'Browse the things AppraiseJS can do in your app and make your own.',
}

export default async function StepDefinitionsPage({
  searchParams,
}: {
  searchParams?: Promise<{ step?: string; version?: string; reference?: string }>
} = {}) {
  const params = await searchParams
  const reviewing = params?.step !== undefined || params?.version !== undefined || params?.reference !== undefined
  const project = reviewing ? await requireActiveProjectForMutation() : undefined
  const [response, draftResponse] = await Promise.all([
    listReadyStepDefinitionOptionsAction(),
    listStepDefinitionDraftsAction(),
  ])

  if (response.status !== 200 || draftResponse.status !== 200) {
    return (
      <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
        Unable to load actions: {response.error ?? draftResponse.error ?? 'Try again in a moment.'}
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
  const createHref = project ? withProjectScope('/actions/create', project.id) : '/actions/create'

  return (
    <div className="space-y-4">
      <div>
        <CollectionHeader title="Actions">
          <Button render={<Link href={createHref} />} nativeButton={false} className="rounded-xl">
            <Plus aria-hidden="true" /> Create action
          </Button>
        </CollectionHeader>
        <HeaderSubtitle>
          Actions are the things AppraiseJS can do in your app, like clicking, typing or checking a price. Use the
          built-in ones or make your own.
        </HeaderSubtitle>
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
          projectId={project?.id}
        />
      )}
    </div>
  )
}
