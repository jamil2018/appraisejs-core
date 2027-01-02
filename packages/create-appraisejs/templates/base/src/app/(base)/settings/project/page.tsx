import { connection } from '@/services/automation-repository/store'
import { WorkflowPreference } from './workflow-preference'
import Link from 'next/link'
import { ChooseNativeEngine } from '@/components/projects/choose-native-engine'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { listJourneyEnvironments } from '@/services/environment/environment-service'
import { readProjectDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { DefaultsSettings } from '../defaults-settings'
import { SettingsHeader, type SettingsPageProps } from '../settings-header'

export const metadata = { title: 'Project defaults' }

export default async function ProjectDefaultsPage({ searchParams }: SettingsPageProps) {
  const params = await searchParams
  const project = await requireActiveProject(params.project)
  const nativeReview = process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
  const [defaults, rows, saved] = await Promise.all([
    readProjectDefaults(project.id),
    listJourneyEnvironments(project.id),
    connection(project),
  ])
  const environments = rows.map(({ id, name, browserScope }) => ({ id, name, explorable: Boolean(browserScope) }))
  return (
    <div className="min-w-0 space-y-4">
      <SettingsHeader title="Project defaults" params={params} />
      <div className="max-w-4xl space-y-4">
        {nativeReview && (
          <section className="app-surface space-y-2 rounded-xl p-4">
            <h2 className="font-semibold">Automation engine for {project.displayName}</h2>
            {project.automationFramework ? (
              <p className="text-sm">
                {project.automationFramework === 'SELENIUM' ? 'Selenium WebDriver' : 'Playwright'} · Changing engines
                requires a reviewed migration.
              </p>
            ) : (
              <ChooseNativeEngine project={{ id: project.id, displayName: project.displayName }} />
            )}
          </section>
        )}

        <DefaultsSettings
          key={project.id}
          nativeReview={nativeReview}
          project={{ id: project.id, name: project.displayName, defaults, environments }}
        />
        {saved.destination && (
          <WorkflowPreference projectId={project.id} revision={saved.revision} enabled={!!saved.workflow} />
        )}
        <Link
          className="app-focus inline-flex text-sm text-primary underline"
          href={withProjectScope('/environments', project.id)}
        >
          Manage environments for {project.displayName}
        </Link>
      </div>
    </div>
  )
}
