import { EntityHeader } from '@/components/data-state/entity-screen'
import { getAllEnvironmentsAction } from '@/actions/environments/environment-actions'
import { CollectionResults, collectionLoadError } from '@/components/data-state/collection-layout'
import { Button } from '@/components/ui/button'
import { Plus } from 'lucide-react'
import { Metadata } from 'next'
import Link from 'next/link'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'

import { getEnvironmentTableRows } from './environment-helpers'
import EnvironmentRegistry from './environment-registry'

export const metadata: Metadata = {
  title: 'Environments',
  description: 'Manage test environments and their configurations',
}

export default async function Environments({ searchParams }: { searchParams?: Promise<{ project?: string }> }) {
  const project = await requireActiveProject((await searchParams)?.project)
  const response = await getAllEnvironmentsAction(project.id)
  const environments = getEnvironmentTableRows(response.data)
  const error = collectionLoadError(response)
  const createHref = withProjectScope('/environments/create', project.id)
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <EntityHeader
        title="Environments"
        context={'Environments for ' + project.displayName}
        back={{ href: withProjectScope('/projects?configure=1', project.id), label: 'Project settings' }}
      >
        <Button render={<Link href={createHref} />} nativeButton={false}>
          <Plus aria-hidden="true" data-icon="inline-start" /> New environment
        </Button>
      </EntityHeader>
      <CollectionResults emptyTitle="No environments yet" errorTitle="Unable to load environments" error={error}>
        <EnvironmentRegistry
          key={project.id}
          environments={environments}
          projectId={project.id}
          createHref={createHref}
        />
      </CollectionResults>
    </div>
  )
}
