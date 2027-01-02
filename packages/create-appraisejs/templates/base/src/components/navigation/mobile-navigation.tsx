'use client'

import { useParkComposerDraft } from './composer-draft'

import Link from 'next/link'
import { Menu, Route, Search, SquarePen } from 'lucide-react'
import { useRef, useState, useEffect } from 'react'

import Logo from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { WorkspaceHistorySearch } from '@/components/navigation/workspace-history-search'
import { workspaceHistoryLabel } from '@/lib/conversation/workspace-history'

import { useSidebarPreferences } from './sidebar-preferences'
import { SidebarArchive, RecentItemLink, recentWorkspaceItems, type RecentWorkspaceItem } from './app-sidebar'
import ActionsNavigation from './actions-navigation'
import SettingsNavigation from './settings-navigation'
import WorkspaceNavigation from './workspace-navigation'
import NavCommand from './nav-command'
import { integrationNavigationItems } from './nav-command-helpers'
import { useSectionHref } from './project-resume'
import ProjectSelector from './project-selector'
import {
  currentNavigationArea,
  emptyNavigationProjects,
  navigationAreas,
  projectScopedHref,
  type ProjectNavigationProps,
  useProjectNavigationState,
} from './project-navigation-helpers'

const mobileLinkClass =
  'app-nav-item app-focus flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted'

export default function MobileNavigation({
  actionDrafts,
  authoringNavigation,
  projects = emptyNavigationProjects,
  cookieProjectId,
  recentItems = {},
}: ProjectNavigationProps & { recentItems?: Record<string, RecentWorkspaceItem[]> }) {
  const { pathname, projectId, sections } = useProjectNavigationState({
    projects,
    cookieProjectId,
  })
  const { archive } = useSidebarPreferences()
  const [open, setOpen] = useState(false)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const area = currentNavigationArea(pathname)
  const park = useParkComposerDraft()
  const sectionLinks = {
    chats: useSectionHref(projectId, '/conversations/new'),
    workspace: useSectionHref(projectId, '/dashboard'),
    actions: useSectionHref(projectId, '/actions'),
  }
  const close = () => setOpen(false)
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)')
    const closeOnDesktop = () => {
      if (desktop.matches && !document.querySelector('[role="dialog"][data-nested]')) setOpen(false)
    }
    desktop.addEventListener('change', closeOnDesktop)
    return () => desktop.removeEventListener('change', closeOnDesktop)
  }, [])

  if (!projects.length && pathname === '/projects') return null

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div className="app-glass flex h-12 items-center justify-between border-b border-border/60 px-3">
        <Link
          href={projectScopedHref('/', projectId)}
          aria-label="AppraiseJS home"
          className="app-focus flex min-h-11 items-center rounded-lg"
        >
          <Logo compact />
        </Link>
        <DialogTrigger
          render={
            <Button
              ref={menuTrigger}
              variant="ghost"
              size="icon"
              className="size-11"
              aria-label="Open navigation menu"
            />
          }
        >
          <Menu className="size-4" aria-hidden="true" />
        </DialogTrigger>
      </div>
      <DialogContent
        finalFocus={menuTrigger}
        className="left-0 top-0 h-dvh w-[min(20rem,calc(100vw-2.5rem))] max-w-none translate-x-0 translate-y-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none border-y-0 border-l-0 p-0 sm:rounded-none"
      >
        <DialogTitle className="sr-only">Navigation menu</DialogTitle>
        <DialogDescription className="sr-only">Navigate AppraiseJS or open the command palette.</DialogDescription>
        <div className="border-b border-border/60 px-4 py-3 pr-12">
          <Logo compact />
        </div>
        <div className="px-3 py-2">
          <ProjectSelector
            onNavigate={close}
            projects={projects}
            cookieProjectId={cookieProjectId}
            className="mb-2 h-11 text-sm"
          />
          <NavCommand
            onNavigate={close}
            variant="sidebar"
            label="Search"
            projectId={projectId}
            className="h-11 w-full text-sm"
          />
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-4" aria-label="Primary navigation">
          <div className="mb-2 grid grid-cols-2 gap-1 border-b pb-2" aria-label="App sections" role="group">
            {navigationAreas.map(({ id, label, href, Icon }) => (
              <Link
                key={id}
                href={
                  id === 'chats' || id === 'workspace' || id === 'actions'
                    ? sectionLinks[id]
                    : projectScopedHref(href, projectId)
                }
                className={mobileLinkClass + ' aria-[current=true]:bg-accent'}
                onNavigate={id === 'chats' ? undefined : park}
                aria-current={area === id ? 'true' : undefined}
                onClick={close}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
              </Link>
            ))}
          </div>
          {area === 'chats' && (
            <>
              <Link
                href={projectScopedHref('/conversations/new', projectId)}
                className={mobileLinkClass}
                onClick={close}
              >
                <SquarePen className="size-4 shrink-0" aria-hidden="true" /> New chat
              </Link>
              <Link
                href={projectScopedHref('/quality-journeys/new', projectId)}
                className={mobileLinkClass}
                onClick={close}
              >
                <Route className="size-4 shrink-0" aria-hidden="true" /> New journey
              </Link>
              {projectId && (
                <WorkspaceHistorySearch
                  key={projectId}
                  projectId={projectId}
                  className={`${mobileLinkClass} w-full`}
                  onNavigate={close}
                >
                  <Search className="size-4 shrink-0" aria-hidden="true" /> {workspaceHistoryLabel}
                </WorkspaceHistorySearch>
              )}
              {projectId && (
                <div aria-label="Recent chats and Journeys" role="group" className="mt-2 border-t pt-2">
                  {recentWorkspaceItems(recentItems[projectId] ?? [], 'recent', projectId, archive).map(item => (
                    <RecentItemLink
                      key={item.kind + item.id}
                      item={item}
                      projectId={projectId}
                      activePath={pathname}
                      className={mobileLinkClass}
                      onNavigate={close}
                    />
                  ))}
                  <SidebarArchive
                    projects={projects.filter(project => project.id === projectId)}
                    recentItems={recentItems}
                    pathname={pathname}
                    onNavigate={close}
                  />
                </div>
              )}
            </>
          )}
          {area === 'workspace' && open && (
            <WorkspaceNavigation
              authoringNavigation={authoringNavigation}
              sections={sections}
              pathname={pathname}
              projectId={projectId}
              onNavigate={close}
            />
          )}
          {area === 'actions' && (
            <ActionsNavigation
              drafts={actionDrafts}
              linkClass={mobileLinkClass}
              pathname={pathname}
              projectId={projectId}
              onNavigate={close}
            />
          )}
          {area === 'integrations' && (
            <>
              {(projectId ? integrationNavigationItems : []).map(({ href, label, icon: Icon }) => (
                <Link
                  key={href}
                  href={projectScopedHref(href, projectId)}
                  prefetch={false}
                  aria-current={
                    pathname === href ||
                    pathname.startsWith(href + '/') ||
                    (href === '/collaboration/repository' && pathname === '/collaboration/github')
                      ? 'page'
                      : undefined
                  }
                  className={mobileLinkClass}
                  onClick={close}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
                </Link>
              ))}
            </>
          )}
          {area === 'settings' && <SettingsNavigation pathname={pathname} projectId={projectId} onNavigate={close} />}
        </nav>
      </DialogContent>
    </Dialog>
  )
}
