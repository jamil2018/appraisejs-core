import { readEffectiveDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { preferredEnvironment } from '@/lib/workspace-defaults/defaults'
import { listJourneyEnvironments } from '@/services/environment/environment-service'
import { listJourneyTemplates } from '@/services/coordinator/journey-template-service'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import ProjectSelector from '@/components/navigation/project-selector'
import { listProjectNavigationOptions, requireActiveProject } from '@/lib/active-project'
import { managedWorkerProviderSchema } from '@/lib/quality-journey/managed-worker-preferences'
import { journeyRecordReferenceSchema } from '@/lib/quality-journey/record-context'
import { sharedTaskProviderDefault } from '@/lib/quality-journey/shared-task-provider-default'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'
import { loadJourneyRecordContext } from '@/services/coordinator/quality-journey-record-context'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { QualityJourneyCreateForm } from '../quality-journey-create-form'
import { BriefAttention } from './brief-attention'

export const metadata: Metadata = { title: 'New Quality Journey', description: 'Start a Quality Journey.' }

type BriefParams = { project?: string; predecessor?: string; kind?: string; record?: string; assistant?: string }

function requestedRecord({ kind, record }: BriefParams) {
  if (kind === undefined && record === undefined) return undefined
  const reference = journeyRecordReferenceSchema.safeParse({ kind, id: record })
  if (!reference.success) notFound()
  return reference.data
}

async function resolveBriefContext(projectId: string, params: BriefParams) {
  const reference = requestedRecord(params)
  if (!reference) return undefined
  return (await loadJourneyRecordContext(projectId, reference)) ?? notFound()
}

export default async function NewQualityJourneyPage({ searchParams }: { searchParams?: Promise<BriefParams> }) {
  const params = (await searchParams) ?? {}
  const [project, projects] = await Promise.all([requireActiveProject(params.project), listProjectNavigationOptions()])
  const context = await resolveBriefContext(project.id, params)
  const returnParams = new URLSearchParams({ project: project.id })
  if (params.predecessor) returnParams.set('predecessor', params.predecessor)
  if (params.kind) returnParams.set('kind', params.kind)
  if (params.record) returnParams.set('record', params.record)
  const providerScope = {
    targetProjectId: project.id,
    returnTo: `/quality-journeys/new?${returnParams}`,
  }
  const initialProviderChoices = await readCurrentManagedJourneyProviderChoices(providerScope)
  const requestedProvider = managedWorkerProviderSchema.safeParse(params.assistant)
  const preferredProvider = requestedProvider.data
  const defaults = await readEffectiveDefaults(project.id)
  const defaultSelection =
    !preferredProvider && !isChatGptReviewMode()
      ? (defaults.journey ?? sharedTaskProviderDefault(initialProviderChoices))
      : undefined
  const [environments, templates] = await Promise.all([
    listJourneyEnvironments(project.id),
    listJourneyTemplates(project.id),
  ])
  return (
    <QualityJourneyCreateForm
      environments={environments}
      templateOptions={templates.map(({ id, name, description }) => ({
        id,
        name,
        description,
      }))}
      key={JSON.stringify([
        project.id,
        params.predecessor,
        context,
        requestedProvider.success ? requestedProvider.data : null,
      ])}
      predecessorJourneyId={params.predecessor}
      preferredProvider={preferredProvider}
      defaultSelection={defaultSelection}
      savedModelDefault={!!defaults.journey && defaultSelection === defaults.journey}
      defaultAutonomy={defaults.autonomy}
      preferredEnvironmentId={preferredEnvironment(
        environments.filter(env => env.browserScope),
        defaults,
        'journeyExplorationEnvironmentId',
      )}
      projectId={project.id}
      projectName={project.displayName}
      projectSelector={<ProjectSelector projects={projects} cookieProjectId={project.id} composer className="h-8" />}
      initialProviderChoices={initialProviderChoices}
      providerScope={providerScope}
      recordContext={context}
      headerAction={context ? undefined : <BriefAttention projectId={project.id} />}
    />
  )
}
