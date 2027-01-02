import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { settingsNavigationItems } from './nav-command-helpers'
import { AI_PROVIDERS_PATH, withProjectScope } from '@/lib/project-scope'
import { projectScopedHref } from './project-navigation-helpers'

type SettingsNavigationProps = {
  pathname: string
  projectId?: string
  onNavigate?: () => void
}

export default function SettingsNavigation({ pathname, projectId, onNavigate }: SettingsNavigationProps) {
  const params = useSearchParams()
  const returnTo = projectId && params.get('project') === projectId ? params.get('returnTo') : null
  return (
    <section className="space-y-px">
      <h2 className="mb-1 px-2.5 text-[13px] font-medium text-muted-foreground">Preferences</h2>
      {settingsNavigationItems.map(({ href, label, icon: Icon }) => {
        const link =
          returnTo && href === AI_PROVIDERS_PATH && projectId
            ? withProjectScope(href, projectId)
            : projectScopedHref(href, projectId)
        return (
          <Link
            key={href}
            href={returnTo && href.startsWith('/settings') ? link + '&returnTo=' + encodeURIComponent(returnTo) : link}
            aria-current={pathname === href ? 'page' : undefined}
            onClick={onNavigate}
            prefetch={false}
            className="app-nav-item app-focus flex min-h-11 items-center gap-2 rounded-lg px-2.5 py-1 text-sm hover:bg-muted lg:min-h-8"
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            {label}
          </Link>
        )
      })}
    </section>
  )
}
