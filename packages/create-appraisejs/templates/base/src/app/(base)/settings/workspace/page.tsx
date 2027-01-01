import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { readActiveProjectCookie } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { resolveActiveProject } from '@/services/target-project/target-project-service'
import { SettingsHeader, type SettingsPageProps } from '../settings-header'

export const metadata = { title: 'Workspace links' }

export default async function WorkspaceLinksPage({ searchParams }: SettingsPageProps) {
  const [params, cookieProjectId] = await Promise.all([searchParams, readActiveProjectCookie()])
  const project = await resolveActiveProject({
    urlProjectId: typeof params.project === 'string' ? params.project : undefined,
    cookieProjectId,
  })
  const scoped = (href: string) => (project ? withProjectScope(href, project.id) : href)
  return (
    <div className="min-w-0 space-y-4">
      <SettingsHeader title="Workspace links" params={params} />
      <div className="app-surface max-w-4xl divide-y divide-border rounded-xl">
        <SettingsLink href={scoped('/projects')} title="Manage projects" />
        <SettingsLink href={scoped('/collaboration/ai-providers')} title="Provider connections" />
        <SettingsLink href={scoped('/collaboration/repository')} title="Git repository and base branch" />
        <SettingsLink href={scoped('/collaboration/setup-ci')} title="CI destinations" />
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
