import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { environmentFirst, preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import { getAllEnvironmentsAction } from '@/actions/environments/environment-actions'
import { getAllLocatorGroupsAction } from '@/actions/locator-groups/locator-group-actions'
import { getAllModulesAction } from '@/actions/modules/module-actions'
import { EntityHeader } from '@/components/data-state/entity-screen'
import { authoringReturnTo, authoringHref } from '@/lib/authoring-location'
import { requireExecutionModule } from '@/services/module/module-execution-scope'
import type { Metadata } from 'next'
import { z } from 'zod'
import { getEnvironmentRows, getLocatorGroupRows, getModuleRows } from './create-locator-workspace-helpers'
import CreateLocatorWorkspace from './create-locator-workspace'
import { requireActiveProject } from '@/lib/active-project'
import prisma from '@/config/db-config'
import { notFound } from 'next/navigation'
import { readEditorHandoff } from '@/services/conversation/editor-handoff'
import { ServiceError } from '@/services/shared/errors'
import { withProjectScope } from '@/lib/project-scope'

export const metadata: Metadata = {
  title: 'Create Locator',
  description: 'Create a new locator manually or by picking a single selector from Chromium with the local companion.',
}

const CreateLocatorPage = async ({
  searchParams,
}: {
  searchParams?: Promise<{ project?: string; fromChat?: string; offer?: string; module?: string; back?: string }>
}) => {
  const params = await searchParams
  const project = await requireActiveProject(params?.project)
  const selectedModule = await requireExecutionModule(project.id, params?.module)
  const conversationId = z.guid().safeParse(params?.fromChat).data
  const [
    { data: environments, error: environmentsError },
    { data: locatorGroups, error: locatorGroupsError },
    { data: modules, error: modulesError },
    conversation,
    suggestion,
  ] = await Promise.all([
    getAllEnvironmentsAction(project.id),
    getAllLocatorGroupsAction(),
    getAllModulesAction(),
    conversationId
      ? prisma.projectConversation.findFirst({
          where: { id: conversationId, targetProjectId: project.id },
          select: { id: true },
        })
      : null,
    params?.offer === undefined
      ? undefined
      : readEditorHandoff(project.id, 'locator', params.fromChat, params.offer).catch(error => {
          if (error instanceof ServiceError && error.code === 'NOT_FOUND') notFound()
          throw error
        }),
  ])

  const loadError = environmentsError || locatorGroupsError || modulesError
  if (loadError) {
    return <div>Error: {loadError}</div>
  }

  const rows = getEnvironmentRows(environments)
  const defaults = await readEffectiveDefaults(project.id)
  const environmentRows = environmentFirst(rows, preferredEnvironment(rows, defaults, 'locatorPickerEnvironmentId'))
  const locatorGroupRows = getLocatorGroupRows(locatorGroups)
  const moduleRows = getModuleRows(modules)
  const returnToChat = conversation ? withProjectScope(`/conversations/${conversation.id}`, project.id) : undefined

  return (
    <div className="min-w-0 space-y-4">
      <EntityHeader
        title="Create Locator"
        context={selectedModule?.name ?? project.displayName}
        description="Pick a selector in Chromium or enter one manually."
        back={
          selectedModule
            ? {
                href:
                  authoringReturnTo(params?.back, project.id) ??
                  authoringHref(project.id, { module: selectedModule.id, view: 'locators' }),
                label: 'Back to module locators',
              }
            : undefined
        }
      />
      <CreateLocatorWorkspace
        key={JSON.stringify([project.id, selectedModule?.id, environmentRows.map(row => row.id)])}
        environments={environmentRows}
        locatorGroups={
          selectedModule ? locatorGroupRows.filter(group => group.moduleId === selectedModule.id) : locatorGroupRows
        }
        modules={selectedModule ? moduleRows.filter(item => item.id === selectedModule.id) : moduleRows}
        initialValues={
          selectedModule || suggestion ? { moduleId: selectedModule?.id, locatorName: suggestion?.name } : undefined
        }
        authoringReturn={
          selectedModule
            ? (authoringReturnTo(params?.back, project.id) ??
              authoringHref(project.id, { module: selectedModule.id, view: 'locators' }))
            : undefined
        }
        projectId={project.id}
        returnToChat={returnToChat}
      />
    </div>
  )
}

export default CreateLocatorPage
