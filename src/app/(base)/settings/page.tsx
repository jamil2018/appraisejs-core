import { ArrowLeft, ChevronRight } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'

import { ChooseNativeEngine } from '@/components/projects/choose-native-engine'
import PageHeader from '@/components/typography/page-header'
import { readActiveProjectCookie } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { resolveActiveProject } from '@/services/target-project/target-project-service'

import { listJourneyEnvironments } from '@/services/environment/environment-service'
import { readPersonalDefaults, readProjectDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { DefaultsSettings } from './defaults-settings'
import { AppearanceSettings } from './appearance-settings'
import { resolveSavedWorkReturn } from './saved-work-return'

export const metadata: Metadata = {
  title: 'Settings',
  description: 'Manage appearance, workspace preferences, and agent setup.',
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams?: Promise<{ project?: string; returnTo?: string }>
}) {
  const [params, cookieProjectId] = await Promise.all([searchParams, readActiveProjectCookie()])
  const project = await resolveActiveProject({
    urlProjectId: typeof params?.project === 'string' ? params.project : undefined,
    cookieProjectId,
  })
  const nativeReview = process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
  const scoped = (href: string) => (project ? withProjectScope(href, project.id) : href)
  const [personal, projectDefaults, environments] = await Promise.all([
    readPersonalDefaults(),
    project ? readProjectDefaults(project.id) : {},
    project
      ? listJourneyEnvironments(project.id).then(rows =>
          rows.map(({ id, name, browserScope }) => ({ id, name, explorable: Boolean(browserScope) })),
        )
      : [],
  ])
  const savedWork = await resolveSavedWorkReturn(
    params?.returnTo,
    typeof params?.project === 'string' ? project?.id : undefined,
  )
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeader>Settings</PageHeader>
        {savedWork ? (
          <Link
            className="app-focus inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-primary hover:bg-muted"
            href={savedWork.href}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            {savedWork.kind === 'chat' ? 'Return to chat' : 'Return to Journey'}
          </Link>
        ) : null}
      </div>
      <div className="max-w-4xl">
        <div className="min-w-0 space-y-5">
          <section className="app-surface flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
            <h2 className="text-sm font-semibold">Appearance</h2>
            <AppearanceSettings />
          </section>
          {nativeReview && project && (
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
            nativeReview={nativeReview}
            personal={personal}
            project={
              project
                ? { id: project.id, name: project.displayName, defaults: projectDefaults, environments }
                : undefined
            }
          />
          <section className="flex flex-col gap-2" aria-labelledby="workspace-settings">
            <h2 className="text-sm font-semibold" id="workspace-settings">
              Workspace
            </h2>
            <div className="app-surface divide-y divide-border rounded-xl">
              <SettingsLink href={scoped('/projects')} title="Manage projects" />
              <SettingsLink href={scoped('/settings/environments')} title="Manage environments" />
              <SettingsLink href={scoped('/collaboration/ai-providers')} title="Provider connections" />
              <SettingsLink href={scoped('/collaboration/repository')} title="Git repository and base branch" />
              <SettingsLink href={scoped('/collaboration/setup-ci')} title="CI destinations" />
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

function SettingsLink({ href, title }: { href: string; title: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="app-focus flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm leading-5 first:rounded-t-xl last:rounded-b-xl hover:bg-muted"
    >
      {title}
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}
