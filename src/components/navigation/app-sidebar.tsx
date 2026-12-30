'use client'

import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import {
  managedWorkerProviderLabels,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import { workspaceTitle } from '@/lib/conversation/workspace-title'
import {
  Archive,
  ArchiveRestore,
  ArrowDownWideNarrow,
  ChevronRight,
  Folder,
  Moon,
  Plus,
  ListCollapse,
  PanelLeftClose,
  PanelLeftOpen,
  Route,
  Settings,
  SquarePen,
  Sun,
} from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import { useTheme } from 'next-themes'
import { type ReactNode, useState } from 'react'

import Logo from '@/components/logo'
import EditProjectDialog from '@/components/projects/edit-project-dialog'
import RegisterProjectDialog from '@/components/projects/register-project-dialog'
import { useThemeHydrated } from '@/components/theme/theme-provider'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { WorkspaceHistorySearch } from '@/components/navigation/workspace-history-search'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { displayStageForQualityJourney, qualityJourneyLabel } from '@/lib/quality-journey/presentation'
import { withProjectScope } from '@/lib/project-scope'
import { cn } from '@/lib/utils'
import type { JourneyNavigationItem } from '@/services/coordinator/quality-journey-query-service'

import ActionsNavigation from './actions-navigation'
import WorkspaceNavigation from './workspace-navigation'
import NavCommand from './nav-command'
import NavigationSections from './navigation-sections'
import ProjectSelector from './project-selector'
import {
  archiveKey,
  setSidebarArchived,
  type SidebarArchiveEntry,
  navigationSidebarWidth,
  saveSidebarPreferences,
  useSidebarPreferences,
} from './sidebar-preferences'
import { SidebarResizeHandle } from './sidebar-resize-handle'
import {
  aiProvidersNavigationItem,
  integrationNavigationItems,
  type NavigationCommandItem,
  type NavigationSection,
} from './nav-command-helpers'
import {
  currentNavigationArea,
  emptyNavigationProjects,
  navigationAreas as areas,
  type ActionDraftLink,
  type AuthoringNavigationSeed,
  type NavigationArea as SidebarArea,
  isNavigationItemActive,
  projectScopedHref,
  type ProjectNavigationProps,
  useProjectNavigationState,
} from './project-navigation-helpers'

export type RecentWorkspaceItem =
  | JourneyNavigationItem
  | {
      kind: 'chat'
      id: string
      title: string
      provider?: ManagedWorkerProvider
      updatedAt: number
      status: 'CHAT'
      presentation?: never
    }

type AppSidebarProps = ProjectNavigationProps & {
  recentItems?: Record<string, RecentWorkspaceItem[]>
}

const navigationPaneId = 'workspace-navigation-pane'
const navigationToggleId = 'workspace-navigation-toggle'
const navigationExpandId = 'workspace-navigation-expand'

const attentionStatuses = new Set([
  'ANALYSIS_REVIEW',
  'SCENARIO_REVIEW',
  'REPORT_REVIEW',
  'BLOCKED',
  'PAUSED',
  'Ready for review',
  'Needs attention',
  'Paused',
])
const emptyRecentItems: Record<string, RecentWorkspaceItem[]> = {}

const navLinkClass =
  'app-nav-item app-focus flex min-h-8 min-w-0 items-center gap-2 rounded-xl px-2 py-1 text-left text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'

function sectionItemIsCurrent(pathname: string, href: string) {
  if (pathname.startsWith('/environments/')) return href === '/settings/environments'
  const section = pathname === '/collaboration/github' ? '/collaboration/repository' : pathname
  return href === '/settings' ? pathname === href : isNavigationItemActive(section, href)
}

function SidebarNavItem({
  item,
  pathname,
  projectId,
}: {
  item: NavigationCommandItem
  pathname: string
  projectId?: string
}) {
  const Icon = item.icon

  return (
    <Link
      href={projectScopedHref(item.href, projectId)}
      prefetch={false}
      className={navLinkClass}
      aria-current={sectionItemIsCurrent(pathname, item.href) ? 'page' : undefined}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
      <span className="min-w-0 flex-1">{item.label}</span>
    </Link>
  )
}

function recentItemStatus(item: RecentWorkspaceItem, needsAttention: boolean) {
  if (item.kind === 'chat') return 'Chat'
  return needsAttention ? qualityJourneyLabel(item.status) : displayStageForQualityJourney(item.status).label
}

function recentItemPresentation(item: RecentWorkspaceItem) {
  const projection = item.presentation
  if (projection)
    return { status: projection.compactLabel, needsAttention: attentionStatuses.has(projection.statusLabel) }
  const needsAttention = attentionStatuses.has(item.status)
  return { status: recentItemStatus(item, needsAttention), needsAttention }
}

const recentItemRoutes = {
  chat: '/conversations',
  journey: '/quality-journeys',
}

export function RecentItemLink({
  item,
  projectId,
  activePath,
  onNavigate,
  className = navLinkClass,
  archived = false,
}: {
  item: RecentWorkspaceItem | SidebarArchiveEntry
  archived?: boolean
  projectId: string
  activePath?: string
  onNavigate?: () => void
  className?: string
}) {
  const id = encodeURIComponent(item.id)
  const path = `${recentItemRoutes[item.kind]}/${id}`
  const { status, needsAttention } =
    'status' in item
      ? recentItemPresentation(item)
      : { status: item.kind === 'chat' ? 'Chat' : 'Journey', needsAttention: false }
  const ActionIcon = archived ? ArchiveRestore : Archive
  const action = archived ? 'Restore' : 'Archive'
  const isChat = item.kind === 'chat'
  const Icon = isChat ? SquarePen : Route
  const providerName = item.provider && managedWorkerProviderLabels[item.provider]

  return (
    <div className="group/recent relative flex min-w-0 items-center">
      <Link
        href={withProjectScope(path, projectId)}
        prefetch={false}
        className={cn(
          className,
          'min-w-0 flex-1 group-focus-within/recent:pr-9 group-hover/recent:pr-9 [@media(hover:none)]:pr-9',
        )}
        aria-current={activePath === path ? 'page' : undefined}
        title={[item.title, providerName, status].filter(Boolean).join(' · ')}
        onNavigate={onNavigate}
      >
        {item.provider ? (
          <span className="flex shrink-0 items-center gap-1 text-foreground/90">
            <ProviderIcon provider={item.provider} label />
            <Icon className="size-3 text-muted-foreground" aria-hidden="true" />
          </span>
        ) : (
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {needsAttention && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />}
        <span className="sr-only"> · {isChat ? 'Chat' : archived ? 'Journey' : 'Journey · ' + status}</span>
      </Link>
      <button
        type="button"
        className={cn(
          projectActionClass,
          'absolute right-1 opacity-0 transition-opacity group-focus-within/recent:opacity-100 group-hover/recent:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100',
        )}
        aria-label={`${action} ${isChat ? 'chat' : 'Journey'} ${item.title}`}
        title={action}
        onClick={() =>
          setSidebarArchived(
            { projectId, kind: item.kind, id: item.id, title: item.title, provider: item.provider },
            !archived,
          )
        }
      >
        <ActionIcon aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  )
}

const projectActionClass =
  'app-focus grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground'

const recentItemLimit = 8

export function recentWorkspaceItems(
  items: RecentWorkspaceItem[],
  sort: 'recent' | 'title' = 'recent',
  projectId?: string,
  archive: SidebarArchiveEntry[] = [],
) {
  const hidden = new Set(archive.filter(entry => entry.projectId === projectId).map(archiveKey))
  const recent = items
    .filter(item => !projectId || !hidden.has(archiveKey({ ...item, projectId })))
    .slice(0, recentItemLimit)
  return sort === 'title' ? recent.toSorted((a, b) => a.title.localeCompare(b.title)) : recent
}

export function SidebarArchive({
  projects,
  recentItems,
  pathname,
  onNavigate,
}: {
  projects: NonNullable<ProjectNavigationProps['projects']>
  recentItems: NonNullable<AppSidebarProps['recentItems']>
  pathname: string
  onNavigate?: () => void
}) {
  const { archive } = useSidebarPreferences()
  const groups = projects
    .map(project => ({ project, items: archive.filter(entry => entry.projectId === project.id) }))
    .filter(group => group.items.length)
  return (
    <details className="group/archive mt-3 border-t border-border/60 pt-2">
      <summary className="app-focus flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-xl px-2 text-[15px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Archive className="size-4" aria-hidden="true" />
        Archive
        <ChevronRight
          aria-hidden="true"
          className="ml-auto size-3.5 group-open/archive:rotate-90 motion-safe:transition-transform"
        />
      </summary>
      {groups.length === 0 && <p className="px-2 py-2 text-xs text-muted-foreground">No archived chats or Journeys</p>}
      {groups.map(({ project, items }) => (
        <div key={project.id} className="mt-2 space-y-1 pl-2">
          <p className="truncate px-2 text-xs font-medium text-muted-foreground">{project.displayName}</p>
          {items.map(entry => {
            const current = recentItems[project.id]?.find(item => item.kind === entry.kind && item.id === entry.id)
            return (
              <RecentItemLink
                key={archiveKey(entry)}
                archived
                item={current ?? { ...entry, title: workspaceTitle(entry.title) }}
                projectId={project.id}
                activePath={pathname}
                onNavigate={onNavigate}
              />
            )
          })}
        </div>
      ))}
    </details>
  )
}

function RecentItems({
  projects,
  recentItems,
  projectId,
  pathname,
  sort,
  expandedProjects,
  onToggleProject,
}: {
  projects: NonNullable<ProjectNavigationProps['projects']>
  recentItems: NonNullable<AppSidebarProps['recentItems']>
  projectId?: string
  pathname: string
  sort: 'recent' | 'title'
  expandedProjects: Record<string, boolean>
  onToggleProject: (projectId: string) => void
}) {
  const { archive } = useSidebarPreferences()
  return (
    <div className="space-y-1">
      {projects.map(project => {
        const items = recentWorkspaceItems(recentItems[project.id] ?? [], sort, project.id, archive)
        return (
          <div key={project.id} data-active={project.id === projectId} className="group/row relative">
            <details
              open={expandedProjects[project.id] ?? project.id === projectId}
              className="group/project"
              data-project-journeys={project.id}
            >
              <summary
                onClick={event => {
                  event.preventDefault()
                  onToggleProject(project.id)
                }}
                className="app-focus flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-foreground hover:bg-muted group-has-[[data-project-actions]:focus-within]/row:pr-[5.5rem] group-has-[[data-project-actions]:hover]/row:pr-[5.5rem] group-has-[summary:focus-visible]/row:pr-[5.5rem] group-has-[summary:hover]/row:pr-[5.5rem] group-data-[active=true]/row:pr-[5.5rem] [&::-webkit-details-marker]:hidden [@media(hover:none)]:pr-[5.5rem]"
              >
                <ChevronRight
                  className="size-3 shrink-0 group-open/project:rotate-90 motion-safe:transition-transform"
                  aria-hidden="true"
                />
                <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate" title={project.displayName}>
                  {project.displayName}
                </span>
              </summary>
              <div className="ml-3.5 space-y-3 border-l border-border pb-2 pl-2.5 pt-1 motion-safe:duration-150 motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:group-open/project:animate-in">
                {!items.length && (
                  <p className="px-2 py-1 text-xs text-muted-foreground">No recent chats or Journeys</p>
                )}
                {items.map(item => (
                  <RecentItemLink key={item.kind + item.id} item={item} projectId={project.id} activePath={pathname} />
                ))}
              </div>
            </details>
            <div
              data-project-actions
              className="absolute right-1 top-0 flex h-8 items-center opacity-0 focus-within:translate-x-0 focus-within:opacity-100 hover:translate-x-0 hover:opacity-100 group-has-[summary:focus-visible]/row:translate-x-0 group-has-[summary:hover]/row:translate-x-0 group-has-[summary:focus-visible]/row:opacity-100 group-has-[summary:hover]/row:opacity-100 group-data-[active=true]/row:translate-x-0 group-data-[active=true]/row:opacity-100 motion-safe:translate-x-1 motion-safe:transition-[opacity,transform] motion-safe:duration-200 [@media(hover:none)]:translate-x-0 [@media(hover:none)]:opacity-100"
            >
              {[
                { label: 'New chat', href: '/conversations/new', Icon: SquarePen },
                { label: 'New journey', href: '/quality-journeys/new', Icon: Route },
              ].map(({ label, href, Icon }) => (
                <Link
                  key={href}
                  href={withProjectScope(href, project.id)}
                  aria-label={`${label} in ${project.displayName}`}
                  title={label}
                  className={projectActionClass}
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                </Link>
              ))}
              {project.id !== projectId ? (
                <Link
                  href={withProjectScope('/projects?configure=1', project.id)}
                  aria-label={`Project settings in ${project.displayName}`}
                  title="Project settings"
                  className={projectActionClass}
                >
                  <Settings className="size-3.5" aria-hidden="true" />
                </Link>
              ) : (
                <EditProjectDialog
                  project={project}
                  title="Project settings"
                  popover
                  trigger={
                    <button
                      type="button"
                      aria-label={`Project settings in ${project.displayName}`}
                      title="Project settings"
                      className={projectActionClass}
                    >
                      <Settings className="size-3.5" aria-hidden="true" />
                    </button>
                  }
                />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function CreationLinks({ area, projectId }: { area: SidebarArea; projectId?: string }) {
  if (area !== 'chats') return null
  return (
    <div className="space-y-px">
      <Link className={navLinkClass} href={projectScopedHref('/conversations/new', projectId)}>
        <SquarePen className="size-4 shrink-0" aria-hidden="true" /> New chat
      </Link>
      <Link className={navLinkClass} href={projectScopedHref('/quality-journeys/new', projectId)}>
        <Route className="size-4" aria-hidden="true" /> New journey
      </Link>
    </div>
  )
}

function SectionLinks({
  actionDrafts,
  area,
  authoringNavigation,
  sections,
  pathname,
  projectId,
}: {
  actionDrafts?: ActionDraftLink[]
  area: SidebarArea
  authoringNavigation?: AuthoringNavigationSeed
  sections: NavigationSection[]
  pathname: string
  projectId?: string
}) {
  const [, , , system] = sections
  const renderItem = (item: NavigationCommandItem) => (
    <SidebarNavItem key={item.href} item={item} pathname={pathname} projectId={projectId} />
  )
  if (area === 'studio') {
    return (
      <Link className={navLinkClass} aria-current="page" href={projectScopedHref('/studio', projectId)}>
        Journey Configuration Studio
      </Link>
    )
  }
  if (area === 'actions') {
    return (
      <ActionsNavigation drafts={actionDrafts} linkClass={navLinkClass} pathname={pathname} projectId={projectId} />
    )
  }
  if (area === 'integrations') {
    return <>{(projectId ? integrationNavigationItems : [aiProvidersNavigationItem]).map(renderItem)}</>
  }

  if (area === 'workspace') {
    return (
      <WorkspaceNavigation
        authoringNavigation={authoringNavigation}
        sections={sections}
        pathname={pathname}
        projectId={projectId}
      />
    )
  }
  return (
    <NavigationSections
      sections={[{ label: 'Preferences', items: system.items.filter(item => item.href !== '/projects') }]}
      renderItem={renderItem}
    />
  )
}

function SidebarSection({
  actionDrafts,
  area,
  authoringNavigation,
  sections,
  pathname,
  projectId,
  children,
  projectActions,
}: {
  actionDrafts?: ActionDraftLink[]
  area: SidebarArea
  authoringNavigation?: AuthoringNavigationSeed
  sections: NavigationSection[]
  pathname: string
  projectId?: string
  children: ReactNode
  projectActions?: ReactNode
}) {
  const chats = area === 'chats'
  return (
    <nav
      className="flex min-h-0 flex-1 flex-col"
      aria-label={chats ? 'Recent chats and Journeys by project' : 'Section navigation'}
    >
      {chats ? (
        <>
          <div className="group/projects-header flex shrink-0 items-center justify-between px-4 pb-1 pt-2">
            <h2 className="text-[15px] font-medium text-muted-foreground">Projects</h2>
            {projectActions}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">{children}</div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
          <SectionLinks
            actionDrafts={actionDrafts}
            area={area}
            authoringNavigation={authoringNavigation}
            sections={sections}
            pathname={pathname}
            projectId={projectId}
          />
        </div>
      )}
    </nav>
  )
}

function SidebarRailLink({
  item: { id, label, href, Icon },
  current,
  projectId,
}: {
  item: { id: string; label: string; href: string; Icon: typeof SquarePen }
  current?: 'true' | 'page'
  projectId?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href={projectScopedHref(href, projectId)}
            aria-label={label}
            aria-current={current}
            className="app-focus grid size-9 place-items-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-accent aria-[current=true]:bg-accent aria-[current=page]:text-foreground aria-[current=true]:text-foreground"
            data-area={id}
          />
        }
      >
        <Icon className="size-[1.375rem]" strokeWidth={1.8} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent role="tooltip" side="right" className="px-2 py-1">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function SidebarThemeControl() {
  const { resolvedTheme, setTheme } = useTheme()
  const hydrated = useThemeHydrated()
  const lightTheme = hydrated && resolvedTheme === 'light'
  const next = lightTheme
    ? { theme: 'dark', name: 'Dark theme', icon: Moon }
    : { theme: 'light', name: 'Light theme', icon: Sun }
  const Icon = next.icon

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 rounded-xl"
            disabled={!hydrated}
            aria-label={`Switch to ${next.name.toLowerCase()}`}
            onClick={() => setTheme(next.theme)}
          />
        }
      >
        <Icon className="size-[1.375rem]" aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent role="tooltip" side="right" className="px-2 py-1">
        {next.name}
      </TooltipContent>
    </Tooltip>
  )
}

function SidebarRail({
  area,
  projectId,
  collapsed,
  onToggle,
}: {
  area: SidebarArea
  projectId?: string
  collapsed: boolean
  onToggle: () => void
}) {
  return (
    <TooltipProvider delay={150}>
      <nav
        aria-label="App sections"
        className="group/rail flex w-[3.25rem] shrink-0 flex-col items-center gap-1 border-r border-border/35 bg-background py-3"
      >
        {collapsed && <SidebarToggle collapsed onToggle={onToggle} />}
        {collapsed && (
          <SidebarRailLink
            item={{ id: 'new-chat', label: 'New chat', Icon: SquarePen, href: '/conversations/new' }}
            projectId={projectId}
          />
        )}
        {collapsed && (
          <SidebarRailLink
            item={{ id: 'new-journey', label: 'New journey', Icon: Route, href: '/quality-journeys/new' }}
            projectId={projectId}
          />
        )}
        {areas
          .filter(item => item.id !== 'settings' && !(collapsed && projectId && item.id === 'chats'))
          .map(item => (
            <SidebarRailLink
              key={item.id}
              item={item}
              current={area === item.id ? 'true' : undefined}
              projectId={projectId}
            />
          ))}
        <div className="mt-auto flex flex-col items-center gap-1">
          {collapsed && projectId && (
            <WorkspaceHistorySearch
              key={projectId}
              projectId={projectId}
              className="app-focus grid size-8 place-items-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-4"
            />
          )}
          {collapsed && (
            <NavCommand variant="icon" projectId={projectId} className="size-8 text-muted-foreground [&_svg]:size-4" />
          )}
          <SidebarRailLink
            item={areas[areas.length - 1]}
            current={area === areas[areas.length - 1].id ? 'true' : undefined}
            projectId={projectId}
          />
          <SidebarThemeControl />
        </div>
      </nav>
    </TooltipProvider>
  )
}

const sidebarToggleOptions = {
  expand: {
    label: 'Expand sidebar',
    Icon: PanelLeftOpen,
    id: navigationExpandId,
    variant: 'ghost',
    className: 'group relative grid size-11 place-items-center rounded-xl text-foreground',
  },
  collapse: {
    label: 'Collapse sidebar',
    Icon: PanelLeftClose,
    id: navigationToggleId,
    variant: 'ghost',
    className: 'size-7 rounded-xl',
  },
} as const

function SidebarToggle({ collapsed = false, onToggle }: { collapsed?: boolean; onToggle: () => void }) {
  const { label, Icon, ...buttonProps } = sidebarToggleOptions[collapsed ? 'expand' : 'collapse']

  return (
    <TooltipProvider delay={150}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon"
              {...buttonProps}
              aria-label={label}
              aria-expanded={!collapsed}
              aria-controls={navigationPaneId}
              onClick={onToggle}
            />
          }
        >
          {collapsed ? (
            <>
              <Image
                src="/logo.svg"
                alt=""
                width={42}
                height={42}
                className="pointer-events-none col-start-1 row-start-1 opacity-100 transition-[opacity,scale] duration-200 group-hover/rail:scale-75 group-hover/rail:opacity-0 group-has-[:focus-visible]/rail:scale-75 group-has-[:focus-visible]/rail:opacity-0 motion-reduce:transition-none [.light_&]:content-[url(/logo-light.svg)]"
              />
              <Icon
                aria-hidden="true"
                className="col-start-1 row-start-1 !size-[1.375rem] scale-75 opacity-0 transition-[opacity,scale] duration-200 group-hover/rail:scale-100 group-hover/rail:opacity-100 group-has-[:focus-visible]/rail:scale-100 group-has-[:focus-visible]/rail:opacity-100 motion-reduce:transition-none"
              />
            </>
          ) : (
            <Icon aria-hidden="true" />
          )}
        </TooltipTrigger>
        <TooltipContent role="tooltip" side="right" className="px-2 py-1">
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function SidebarPane({
  collapsed,
  navigationWidth,
  resizing,
  onResize,
  onResizeCommit,
  children,
}: {
  collapsed: boolean
  navigationWidth: number
  resizing: boolean
  onResize: (width: number) => void
  onResizeCommit: (width: number) => void
  children: ReactNode
}) {
  return (
    <div
      id={navigationPaneId}
      inert={collapsed}
      data-collapsed={collapsed}
      className={cn(
        'group/navigation relative h-full',
        resizing ? 'transition-none' : 'transition-[width] duration-200 ease-in-out motion-reduce:transition-none',
      )}
      style={{ width: collapsed ? 0 : navigationWidth }}
    >
      {!collapsed && (
        <SidebarResizeHandle
          side="left"
          controls={navigationPaneId}
          width={navigationWidth}
          minWidth={navigationSidebarWidth.min}
          maxWidth={navigationSidebarWidth.max}
          onResize={onResize}
          onResizeCommit={onResizeCommit}
        />
      )}
      <div className="absolute inset-0 overflow-clip bg-card group-data-[collapsed=true]/navigation:bg-transparent">
        <div
          className="@container absolute inset-y-0 right-0 flex flex-col border-r border-border/35"
          style={{ width: navigationWidth }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

export default function AppSidebar({
  actionDrafts,
  authoringNavigation,
  projects = emptyNavigationProjects,
  cookieProjectId,
  recentItems = emptyRecentItems,
}: AppSidebarProps) {
  const { pathname, projectId, sections } = useProjectNavigationState({
    projects,
    cookieProjectId,
  })
  const area = currentNavigationArea(pathname)
  const { navigationCollapsed: collapsed, navigationWidth: savedWidth } = useSidebarPreferences()
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const navigationWidth = dragWidth ?? savedWidth
  const [sort, setSort] = useState<'recent' | 'title'>('recent')
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({})
  const [registerOpen, setRegisterOpen] = useState(false)
  const chats = area === 'chats'

  function toggleNavigation() {
    saveSidebarPreferences({ navigationCollapsed: !collapsed })
    const nextToggleId = collapsed ? navigationToggleId : navigationExpandId
    requestAnimationFrame(() => document.getElementById(nextToggleId)?.focus({ preventScroll: true }))
  }

  return (
    <aside className="sticky top-0 z-40 hidden h-dvh shrink-0 lg:flex" data-persistent-navigation>
      <SidebarRail area={area} projectId={projectId} collapsed={collapsed} onToggle={toggleNavigation} />
      <SidebarPane
        collapsed={collapsed}
        navigationWidth={navigationWidth}
        resizing={dragWidth !== null}
        onResize={setDragWidth}
        onResizeCommit={width => {
          saveSidebarPreferences({ navigationWidth: width })
          setDragWidth(null)
        }}
      >
        <div className="shrink-0 space-y-1 border-b border-border/35 px-2.5 pb-2 pt-1.5">
          <div className="flex h-10 items-center justify-between">
            <Link
              href={projectScopedHref('/', projectId)}
              className="app-focus rounded-lg"
              aria-label="AppraiseJS home"
            >
              <Logo compact compactMarkSize={52} />
            </Link>
            <div className="flex shrink-0 items-center">
              {chats && (
                <>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          size="icon"
                          className="size-7 rounded-xl"
                          variant="ghost"
                          aria-label="Sort recent chats and Journeys"
                        />
                      }
                    >
                      <ArrowDownWideNarrow aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuCheckboxItem checked={sort === 'recent'} onCheckedChange={() => setSort('recent')}>
                        Recently updated
                      </DropdownMenuCheckboxItem>
                      <DropdownMenuCheckboxItem checked={sort === 'title'} onCheckedChange={() => setSort('title')}>
                        Title A–Z
                      </DropdownMenuCheckboxItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {!collapsed && projectId && (
                    <WorkspaceHistorySearch
                      key={projectId}
                      projectId={projectId}
                      className="app-focus grid size-7 place-items-center rounded-xl hover:bg-muted"
                    />
                  )}
                </>
              )}
              <NavCommand variant="icon" projectId={projectId} />
              <SidebarToggle onToggle={toggleNavigation} />
            </div>
          </div>
          <CreationLinks area={area} projectId={projectId} />
          {!chats && (
            <div className="flex items-center gap-1">
              <ProjectSelector
                projects={projects}
                cookieProjectId={cookieProjectId}
                className="h-8 min-w-0 flex-1 text-xs"
              />
            </div>
          )}
        </div>
        <SidebarSection
          actionDrafts={actionDrafts}
          area={area}
          authoringNavigation={authoringNavigation}
          sections={sections}
          pathname={pathname}
          projectId={projectId}
          projectActions={
            chats && (
              <>
                <div className="flex items-center opacity-0 transition-opacity group-focus-within/projects-header:opacity-100 group-hover/projects-header:opacity-100 [@media(hover:none)]:opacity-100">
                  <button
                    type="button"
                    className={projectActionClass}
                    aria-label="Add project"
                    title="Add project"
                    onClick={() => setRegisterOpen(true)}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={projectActionClass}
                    aria-label="Collapse all project chats"
                    title="Collapse all project chats"
                    onClick={() =>
                      setExpandedProjects(Object.fromEntries(projects.map(project => [project.id, false])))
                    }
                  >
                    <ListCollapse className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
                <RegisterProjectDialog open={registerOpen} onOpenChange={setRegisterOpen} hideTrigger />
              </>
            )
          }
        >
          <RecentItems
            projects={projects}
            recentItems={recentItems}
            projectId={projectId}
            pathname={pathname}
            sort={sort}
            expandedProjects={expandedProjects}
            onToggleProject={id =>
              setExpandedProjects(current => ({ ...current, [id]: !(current[id] ?? id === projectId) }))
            }
          />
          <SidebarArchive projects={projects} recentItems={recentItems} pathname={pathname} />
        </SidebarSection>
      </SidebarPane>
    </aside>
  )
}
