'use client'

import { Layers3, MessagesSquare, Plug, Settings } from 'lucide-react'
import { usePathname, useSearchParams } from 'next/navigation'

import { getSidebarNavigationSections } from './nav-command-helpers'

export const navigationAreas = [
  { id: 'chats', label: 'Chats', href: '/conversations', Icon: MessagesSquare },
  { id: 'workspace', label: 'Workspace', href: '/authoring', Icon: Layers3 },
  { id: 'integrations', label: 'Integrations', href: '/collaboration', Icon: Plug },
  { id: 'settings', label: 'Settings', href: '/settings', Icon: Settings },
] as const

export type NavigationArea = (typeof navigationAreas)[number]['id']

export function currentNavigationArea(pathname: string, agentSetup: boolean): NavigationArea {
  const segment = pathname.split('/')[1]
  if (!segment || segment === 'quality-journeys' || segment === 'conversations') return 'chats'
  if (segment === 'collaboration' || (segment === 'projects' && agentSetup)) return 'integrations'
  if (segment === 'settings' || segment === 'help') return 'settings'
  return 'workspace'
}

export type ProjectNavigationProps = {
  providerRunsEnabled?: boolean
  projects?: Array<{ id: string; displayName: string; canonicalPath: string; description?: string | null }>
  cookieProjectId?: string
}

export const emptyNavigationProjects: NonNullable<ProjectNavigationProps['projects']> = []

export function isNavigationItemActive(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname.startsWith(href)
}

export function projectScopedHref(href: string, projectId?: string) {
  return projectId ? `${href}?project=${encodeURIComponent(projectId)}` : href
}

export function resolveNavigationProjectId(
  projects: ProjectNavigationProps['projects'],
  urlProjectId?: string | null,
  cookieProjectId?: string,
) {
  const candidate = urlProjectId ?? cookieProjectId
  return candidate && projects?.some(project => project.id === candidate) ? candidate : undefined
}

export function useProjectNavigationState({
  providerRunsEnabled = false,
  projects,
  cookieProjectId,
}: ProjectNavigationProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  return {
    pathname,
    searchParams,
    projectId: resolveNavigationProjectId(projects, searchParams.get('project'), cookieProjectId),
    sections: getSidebarNavigationSections({ providerRunsEnabled }),
  }
}
