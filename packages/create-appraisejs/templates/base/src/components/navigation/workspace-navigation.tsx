'use client'

import Link from 'next/link'

import AuthoringNavigation from './authoring-navigation'
import type { NavigationSection } from './nav-command-helpers'
import { isNavigationItemActive, projectScopedHref, type AuthoringNavigationSeed } from './project-navigation-helpers'

const workspaceViews = ['/dashboard', '/knowledge', '/environments']
const linkClass =
  'app-nav-item app-focus flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1 text-sm hover:bg-muted lg:min-h-8'

export default function WorkspaceNavigation({
  authoringNavigation,
  sections,
  pathname,
  projectId,
  onNavigate,
}: {
  authoringNavigation?: AuthoringNavigationSeed
  sections: NavigationSection[]
  pathname: string
  projectId?: string
  onNavigate?: () => void
}) {
  const catalog = new Map(sections.flatMap(section => section.items.map(item => [item.href, item] as const)))

  return (
    <div className="space-y-2">
      <div className="space-y-px">
        {workspaceViews.map(href => {
          const item = catalog.get(href)
          if (!item) return null
          const Icon = item.icon
          return (
            <Link
              key={href}
              className={linkClass}
              href={projectScopedHref(href, projectId)}
              prefetch={projectId ? undefined : false}
              aria-current={isNavigationItemActive(pathname, href) ? 'page' : undefined}
              onClick={onNavigate}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              {item.label}
            </Link>
          )
        })}
      </div>
      {projectId && (
        <AuthoringNavigation
          key={projectId}
          projectId={projectId}
          onNavigate={onNavigate}
          seed={authoringNavigation?.projectId === projectId ? authoringNavigation : undefined}
        />
      )}
    </div>
  )
}
