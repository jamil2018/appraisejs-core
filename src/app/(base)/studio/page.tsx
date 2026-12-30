import { notFound } from 'next/navigation'

import PageHeader from '@/components/typography/page-header'
import { requireActiveProject } from '@/lib/active-project'
import { journeyStudioEnabled } from '@/lib/journey-studio'
import { listJourneyStageVersions } from '@/services/coordinator/journey-stage-registry'

import { listJourneyTemplates } from '@/services/coordinator/journey-template-service'
import { TemplateEditor } from './template-editor'
import { StageEditor } from '../quality-journeys/[journeyId]/stages/stage-editor'

export const metadata = { title: 'Journey Configuration Studio' }

export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; stage?: string; hash?: string; template?: string }>
}) {
  if (!journeyStudioEnabled) notFound()
  const { project: requestedProject, stage, hash, template } = await searchParams
  const project = await requireActiveProject(requestedProject)
  const [versions, templates] = await Promise.all([
    listJourneyStageVersions(project.id),
    listJourneyTemplates(project.id),
  ])

  const selectedStage = versions.find(version => version.id === stage && version.definitionHash === hash)
  const selectedTemplate = templates.find(version => version.id === template)
  const unavailable =
    ((stage !== undefined || hash !== undefined) && !selectedStage) || (template !== undefined && !selectedTemplate)
  return (
    <div className="min-w-0 max-w-3xl space-y-5">
      <header className="space-y-2">
        <PageHeader>Journey Configuration Studio</PageHeader>
        <p className="break-words text-sm text-muted-foreground">{project.displayName}</p>
        <p className="text-sm text-muted-foreground">
          Preview and publish reusable stage versions for this project. Open a Journey to apply a published version.
        </p>
      </header>
      {unavailable && <p role="status">That version is unavailable in this project. Choose a version below.</p>}
      <TemplateEditor
        key={project.id}
        projectId={project.id}
        templates={templates}
        stages={versions}
        selectedVersionId={selectedTemplate?.id}
      />
      <details open={selectedStage ? true : undefined} className="space-y-4 rounded-xl border p-4">
        <summary className="app-focus cursor-pointer font-semibold">Stage library</summary>
        <StageEditor
          key={selectedStage?.id ?? project.id}
          projectId={project.id}
          versions={versions}
          initialVersion={selectedStage}
        />
      </details>
    </div>
  )
}
