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

type LibraryQuery = { step?: string; version?: string; reference?: string; project?: string }
function selectedDefinition(definitions: StepDefinitionOption[], params?: LibraryQuery) {
  if (!params?.step) return undefined
  return definitions.find(
    ({ reference }) =>
      reference.id === params.step &&
      reference.version === params.version &&
      reference.definitionHash === params.reference,
  )
}

async function loadLibrary(projectId: string) {
  const [ready, drafts] = await Promise.all([
    listReadyStepDefinitionOptionsAction(projectId),
    listStepDefinitionDraftsAction(projectId),
  ])
  if (ready.status !== 200 || drafts.status !== 200)
    return { error: ready.error ?? drafts.error ?? 'Unknown registry error.' }
  return {
    definitions: (ready.data ?? []) as StepDefinitionOption[],
    drafts: (drafts.data ?? []) as StepDefinitionDraftSummary[],
  }
}

export default async function StepDefinitionsPage({
  searchParams,
}: {
  searchParams?: Promise<LibraryQuery>
} = {}) {
  const params = await searchParams
  const reviewing = ['step', 'version', 'reference'].some(key => params?.[key as keyof LibraryQuery] !== undefined)
  const project = await requireActiveProjectForMutation(params?.project)
  const library = await loadLibrary(project.id)
  if ('error' in library)
    return (
      <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
        Unable to load Step Definitions: {library.error}
      </div>
    )
  const { definitions, drafts } = library
  const empty = definitions.length === 0 && drafts.length === 0
  const selected = selectedDefinition(definitions, params)
  const createHref = withProjectScope('/step-definitions/create', project.id)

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
          projectId={project.id}
        />
      )}
    </div>
  )
}
