import { getAllModulesAction } from '@/actions/modules/module-actions'
import { CollectionEmpty, CollectionHeader } from '@/components/data-state/collection-layout'
import { Button } from '@/components/ui/button'
import { Plus } from 'lucide-react'
import { notFound } from 'next/navigation'
import { EditModulePopover } from '@/components/modules/edit-module-popover'
import { CreateModulePopover } from '@/components/modules/create-module-popover'
import { authoringReturnTo } from '@/lib/authoring-location'
import { readEditorHandoff } from '@/services/conversation/editor-handoff'
import { ServiceError } from '@/services/shared/errors'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import type { Metadata } from 'next'

import { getModuleTableRows } from './module-helpers'
import ModuleTable from './module-table'

export const metadata: Metadata = {
  title: 'Modules',
  description: 'Manage application modules and their configurations',
}

export default async function Modules({
  searchParams,
}: {
  searchParams?: Promise<{ edit?: string; create?: string; back?: string; fromChat?: string; offer?: string }>
} = {}) {
  const query = await searchParams
  const projectPromise = requireActiveProjectForMutation()
  const modulesPromise = getAllModulesAction()
  const project = await projectPromise
  const open = !query?.edit && query?.create === 'module'
  const [suggestion, { data, error }] = await Promise.all([
    open
      ? readEditorHandoff(project.id, 'module', query.fromChat, query.offer).catch(error => {
          if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
          throw error
        })
      : Promise.resolve(undefined),
    modulesPromise,
  ])
  const rows = getModuleTableRows(data)

  if (error) return <div role="alert">Error: {error}</div>

  const editing = rows.find(row => row.id === query?.edit)
  if (query?.edit && !editing) notFound()
  return (
    <div className="min-w-0 space-y-4">
      <CollectionHeader title="Modules">
        {editing && (
          <EditModulePopover
            key={editing.id}
            projectId={project.id}
            item={editing}
            modules={rows}
            returnTo={authoringReturnTo(query?.back, project.id) ?? withProjectScope('/modules', project.id)}
            trigger={<Button variant="outline">Edit module</Button>}
          />
        )}
        <CreateModulePopover
          key={JSON.stringify([project.id, open, query?.offer])}
          projectId={project.id}
          initialName={suggestion?.name}
          returnTo={
            open ? (authoringReturnTo(query.back, project.id) ?? withProjectScope('/modules', project.id)) : undefined
          }
          trigger={
            <Button type="button">
              <Plus aria-hidden="true" /> New module
            </Button>
          }
        />
      </CollectionHeader>
      {rows.length === 0 ? <CollectionEmpty title="No modules yet" /> : <ModuleTable rows={rows} />}
    </div>
  )
}
