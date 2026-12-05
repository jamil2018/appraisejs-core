'use client'

import Link from 'next/link'
import { History, Menu, Route, Search } from 'lucide-react'
import { useState } from 'react'

import Logo from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { workspaceHistoryHref, workspaceHistoryLabel } from '@/lib/conversation/workspace-history'

import WorkspaceNavigation from './workspace-navigation'
import NavCommand from './nav-command'
import { integrationNavigationItems } from './nav-command-helpers'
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
  providerRunsEnabled = false,
  projects = emptyNavigationProjects,
  cookieProjectId,
}: ProjectNavigationProps) {
  const { pathname, projectId, sections } = useProjectNavigationState({
    providerRunsEnabled,
    projects,
    cookieProjectId,
  })
  const [open, setOpen] = useState(false)
  const area = currentNavigationArea(pathname)
  const close = () => setOpen(false)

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
          render={<Button variant="ghost" size="icon" className="size-11" aria-label="Open navigation menu" />}
        >
          <Menu className="size-4" aria-hidden="true" />
        </DialogTrigger>
      </div>
      <DialogContent className="left-0 top-0 h-dvh w-[min(20rem,calc(100vw-2.5rem))] max-w-none translate-x-0 translate-y-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none border-y-0 border-l-0 p-0 sm:rounded-none">
        <DialogTitle className="sr-only">Navigation menu</DialogTitle>
        <DialogDescription className="sr-only">Navigate AppraiseJS or open the command palette.</DialogDescription>
        <div className="border-b border-border/60 px-4 py-3 pr-12">
          <Logo compact />
        </div>
        <div className="px-3 py-2">
          <ProjectSelector projects={projects} cookieProjectId={cookieProjectId} className="mb-2 h-11 text-sm" />
          <NavCommand
            variant="sidebar"
            label="Search"
            projectId={projectId}
            providerRunsEnabled={providerRunsEnabled}
            className="h-11 w-full text-sm"
          />
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-4" aria-label="Primary navigation">
          <div className="mb-2 grid grid-cols-2 gap-1 border-b pb-2" aria-label="App sections" role="group">
            {navigationAreas.map(({ id, label, href, Icon }) => (
              <Link
                key={id}
                href={projectScopedHref(href, projectId)}
                className={mobileLinkClass}
                aria-current={area === id ? 'true' : undefined}
                onClick={close}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
              </Link>
            ))}
          </div>
          {area === 'chats' && (
            <>
              <Link href={workspaceHistoryHref(projectId)} className={mobileLinkClass} onClick={close}>
                <Search className="size-4 shrink-0" aria-hidden="true" /> {workspaceHistoryLabel}
              </Link>
              <Link href={projectScopedHref('/conversations', projectId)} className={mobileLinkClass} onClick={close}>
                <History className="size-4 shrink-0" aria-hidden="true" /> Chat history
              </Link>
              <Link
                href={projectScopedHref('/quality-journeys', projectId)}
                className={mobileLinkClass}
                onClick={close}
              >
                <Route className="size-4 shrink-0" aria-hidden="true" /> Quality Journeys
              </Link>
            </>
          )}
          {area === 'workspace' && open && (
            <WorkspaceNavigation sections={sections} pathname={pathname} projectId={projectId} onNavigate={close} />
          )}
          {area === 'integrations' && (
            <>
              {integrationNavigationItems.map(({ href, label, icon: Icon }) => (
                <Link key={href} href={projectScopedHref(href, projectId)} className={mobileLinkClass} onClick={close}>
                  <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
                </Link>
              ))}
            </>
          )}
          {area === 'settings' && (
            <Link className={mobileLinkClass} href={projectScopedHref('/help', projectId)} onClick={close}>
              Help
            </Link>
          )}
        </nav>
      </DialogContent>
    </Dialog>
  )
}
