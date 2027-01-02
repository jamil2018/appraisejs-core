'use client'

import { Layers3, MessagesSquare, MousePointerClick, Plug, Settings, PanelsTopLeft } from 'lucide-react'
import { usePathname, useSearchParams } from 'next/navigation'

import type { AuthoringModule } from '@/services/authoring/authoring-browser'

import { AI_PROVIDERS_PATH } from '@/lib/project-scope'
import { journeyStudioEnabled } from '@/lib/journey-studio'

export { currentNavigationArea } from '@/lib/navigation-area'
export type { NavigationArea } from '@/lib/navigation-area'

import { getSidebarNavigationSections } from './nav-command-helpers'

export const navigationAreas = [
  { id: 'chats', label: 'Chats', href: '/conversations/new', Icon: MessagesSquare },
  { id: 'workspace', label: 'Workspace', href: '/dashboard', Icon: Layers3 },
  { id: 'actions', label: 'Actions', href: '/actions', Icon: MousePointerClick },
  { id: 'integrations', label: 'Integrations', href: '/collaboration', Icon: Plug },
  ...(journeyStudioEnabled ? ([{ id: 'studio', label: 'Studio', href: '/studio', Icon: PanelsTopLeft }] as const) : []),
  { id: 'settings', label: 'Settings', href: '/settings', Icon: Settings },
] as const

export type AuthoringNavigationSeed = { projectId: string; pathname: string; modules: AuthoringModule[] }

export type ActionDraftLink = { id: string; title: string }

export type ProjectNavigationProps = {
  actionDrafts?: ActionDraftLink[]
  authoringNavigation?: AuthoringNavigationSeed
  projects?: Array<{
    id: string
    displayName: string
    canonicalPath: string
    description?: string | null
    automationFramework?: 'PLAYWRIGHT' | 'SELENIUM' | null
  }>
  cookieProjectId?: string
}

export const emptyNavigationProjects: NonNullable<ProjectNavigationProps['projects']> = []

export function isNavigationItemActive(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname.startsWith(href)
}

export function projectScopedHref(href: string, projectId?: string) {
  if (href === AI_PROVIDERS_PATH) return href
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

export function useProjectNavigationState({ projects, cookieProjectId }: ProjectNavigationProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  return {
    pathname,
    searchParams,
    projectId: resolveNavigationProjectId(projects, searchParams.get('project'), cookieProjectId),
    sections: getSidebarNavigationSections(),
  }
}
