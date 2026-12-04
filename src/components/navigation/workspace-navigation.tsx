'use client'

import { ChevronRight, Wrench } from 'lucide-react'
import Link from 'next/link'

import AuthoringNavigation from './authoring-navigation'
import type { NavigationCommandItem, NavigationSection } from './nav-command-helpers'
import { isNavigationItemActive, projectScopedHref } from './project-navigation-helpers'

const workspaceViews = ['/dashboard', '/knowledge']
const projectViews = ['/test-runs', '/reports']
const tools = [
  ['/test-suites', 'Test suite library'],
  ['/test-cases', 'Test case library'],
  ['/modules', 'Manage modules'],
  ['/locators', 'All locators'],
  ['/locator-groups', 'Locator groups'],
  ['/step-definitions', 'Step definitions'],
  ['/template-test-cases', 'Case templates'],
  ['/tags', 'Tags'],
  ['/environments', 'Environments'],
  ['/projects', 'Manage projects'],
] as const

const linkClass =
  'app-nav-item app-focus flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1 text-sm hover:bg-muted lg:min-h-8'

export default function WorkspaceNavigation({
  sections,
  pathname,
  projectId,
  onNavigate,
}: {
  sections: NavigationSection[]
  pathname: string
  projectId?: string
  onNavigate?: () => void
}) {
  const catalog = new Map(sections.flatMap(section => section.items.map(item => [item.href, item] as const)))

  function renderItem(href: string, label?: string) {
    const item: NavigationCommandItem | undefined = catalog.get(href)
    if (!item) return null
    const Icon = item.icon
    const active = isNavigationItemActive(pathname, href)
    return (
      <Link
        key={href}
        className={linkClass}
        href={projectScopedHref(href, projectId)}
        aria-current={active ? 'page' : undefined}
        data-active={active}
        onClick={onNavigate}
      >
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {label ?? item.label}
      </Link>
    )
  }

  return (
    <div className="space-y-2">
      {projectId && <AuthoringNavigation key={projectId} projectId={projectId} onNavigate={onNavigate} />}
      <div className="border-t pt-1">
        {workspaceViews.map(href => renderItem(href))}
        {!projectId && projectViews.map(href => renderItem(href))}
      </div>
      <details key={projectId} className="group/tools border-t pt-1">
        <summary className={linkClass + ' cursor-pointer list-none [&::-webkit-details-marker]:hidden'}>
          <Wrench className="size-4 shrink-0" aria-hidden="true" />
          Workspace tools
          <ChevronRight className="ml-auto size-4 shrink-0 group-open/tools:rotate-90" aria-hidden="true" />
        </summary>
        <div className="ml-3 border-l pl-1">{tools.map(([href, label]) => renderItem(href, label))}</div>
      </details>
    </div>
  )
}
