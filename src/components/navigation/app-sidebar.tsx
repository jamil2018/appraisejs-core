'use client'

import {
  ArrowDownWideNarrow,
  ChevronRight,
  Folder,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Route,
  Search,
  Settings,
  SquarePen,
  Sun,
} from 'lucide-react'
import Link from 'next/link'
import { useTheme } from 'next-themes'
import { type ReactNode, useRef, useState } from 'react'

import Logo from '@/components/logo'
import EditProjectDialog from '@/components/projects/edit-project-dialog'
import { useThemeHydrated } from '@/components/theme/theme-provider'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  workspaceHistoryHref,
  workspaceHistoryLabel,
  workspaceHistoryQueryLimit,
} from '@/lib/conversation/workspace-history'
import { displayStageForQualityJourney, qualityJourneyLabel } from '@/lib/quality-journey/presentation'
import { withProjectScope } from '@/lib/project-scope'
import type { JourneyNavigationItem } from '@/services/coordinator/quality-journey-query-service'

import WorkspaceNavigation from './workspace-navigation'
import NavCommand from './nav-command'
import NavigationSections from './navigation-sections'
import ProjectSelector from './project-selector'
import { navigationSidebarWidth, saveSidebarPreferences, useSidebarPreferences } from './sidebar-preferences'
import { SidebarResizeHandle } from './sidebar-resize-handle'
import { integrationNavigationItems, type NavigationCommandItem, type NavigationSection } from './nav-command-helpers'
import {
  currentNavigationArea,
  emptyNavigationProjects,
  navigationAreas as areas,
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
      updatedAt: number
      status: 'CHAT'
    }

type AppSidebarProps = ProjectNavigationProps & {
  recentItems?: Record<string, RecentWorkspaceItem[]>
}

const navigationPaneId = 'workspace-navigation-pane'
const navigationToggleId = 'workspace-navigation-toggle'
const navigationExpandId = 'workspace-navigation-expand'

const attentionStatuses = new Set(['ANALYSIS_REVIEW', 'SCENARIO_REVIEW', 'REPORT_REVIEW', 'BLOCKED', 'PAUSED'])
const emptyRecentItems: Record<string, RecentWorkspaceItem[]> = {}

const navLinkClass =
  'app-nav-item app-focus flex min-h-8 min-w-0 items-center gap-2 rounded-xl px-2 py-1 text-left text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'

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
      className={navLinkClass}
      aria-current={isNavigationItemActive(pathname, item.href) ? 'page' : undefined}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
      <span className="min-w-0 flex-1">{item.label}</span>
    </Link>
  )
}

function recentItemStatus(item: RecentWorkspaceItem, needsAttention: boolean) {
  if (item.kind === 'draft') return 'Draft'
  if (item.kind === 'chat') return 'Chat'
  return needsAttention ? qualityJourneyLabel(item.status) : displayStageForQualityJourney(item.status).label
}

const recentItemRoutes = {
  chat: '/conversations',
  draft: '/quality-journeys/drafts',
  journey: '/quality-journeys',
}

function RecentItemLink({
  item,
  projectId,
  activePath,
  onNavigate,
}: {
  item: RecentWorkspaceItem
  projectId: string
  activePath?: string
  onNavigate?: () => void
}) {
  const id = encodeURIComponent(item.id)
  const path = `${recentItemRoutes[item.kind]}/${id}`
  const needsAttention = attentionStatuses.has(item.status)
  const status = recentItemStatus(item, needsAttention)

  return (
    <Link
      href={withProjectScope(path, projectId)}
      prefetch={false}
      className={navLinkClass}
      aria-current={activePath === path ? 'page' : undefined}
      title={`${item.title} · ${status}`}
      onNavigate={onNavigate}
    >
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {needsAttention && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />}
      <span className="sr-only"> · {status}</span>
    </Link>
  )
}

const projectActionClass =
  'app-focus grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground'

const recentItemLimit = 5
const recentGroups = [
  { kind: 'chat', label: 'Chats', href: '/conversations', viewAll: 'View all chats', empty: 'No chats yet' },
  {
    kind: 'journey',
    label: 'Journeys',
    href: '/quality-journeys',
    viewAll: 'View all Journeys',
    empty: 'No Journeys yet',
  },
] as const

function RecentItemGroup({
  group,
  items,
  projectId,
  activePath,
  sort,
}: {
  group: (typeof recentGroups)[number]
  items: RecentWorkspaceItem[]
  projectId: string
  activePath?: string
  sort: 'recent' | 'title'
}) {
  const { kind, label, href, viewAll, empty } = group
  const recent = items.filter(item => (item.kind === 'chat') === (kind === 'chat')).slice(0, recentItemLimit)
  const visibleItems = sort === 'title' ? recent.toSorted((a, b) => a.title.localeCompare(b.title)) : recent

  return (
    <section aria-label={label} className="space-y-px">
      <h3 className="px-2 py-1 text-xs font-semibold text-selection">{label}</h3>
      {!recent.length && <p className="px-2 py-1 text-xs text-muted-foreground">{empty}</p>}
      {visibleItems.map(item => (
        <RecentItemLink key={item.id} item={item} projectId={projectId} activePath={activePath} />
      ))}
      {recent.length === recentItemLimit && (
        <Button
          className="mt-1 h-7 w-full justify-between px-2 text-xs"
          nativeButton={false}
          render={<Link href={withProjectScope(href, projectId)} prefetch={false} />}
          size="sm"
          variant="outline"
        >
          {viewAll}
          <ChevronRight className="size-3" aria-hidden="true" />
        </Button>
      )}
    </section>
  )
}

function RecentItems({
  projects,
  recentItems,
  projectId,
  pathname,
  sort,
}: {
  projects: NonNullable<ProjectNavigationProps['projects']>
  recentItems: NonNullable<AppSidebarProps['recentItems']>
  projectId?: string
  pathname: string
  sort: 'recent' | 'title'
}) {
  return (
    <div className="space-y-1">
      {projects.map(project => {
        const items = recentItems[project.id] ?? []
        return (
          <div key={project.id} className="group/row relative">
            <details open={project.id === projectId} className="group/project" data-project-journeys={project.id}>
              <summary className="app-focus flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-foreground hover:bg-muted group-has-[[data-project-actions]:focus-within]/row:pr-[5.5rem] group-has-[[data-project-actions]:hover]/row:pr-[5.5rem] group-has-[summary:focus-visible]/row:pr-[5.5rem] group-has-[summary:hover]/row:pr-[5.5rem] [&::-webkit-details-marker]:hidden [@media(hover:none)]:pr-[5.5rem]">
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
                {recentGroups.map(group => (
                  <RecentItemGroup
                    key={group.kind}
                    group={group}
                    items={items}
                    projectId={project.id}
                    activePath={project.id === projectId ? pathname : undefined}
                    sort={sort}
                  />
                ))}
              </div>
            </details>
            <div
              data-project-actions
              className="absolute right-1 top-0 flex h-8 items-center opacity-0 focus-within:translate-x-0 focus-within:opacity-100 hover:translate-x-0 hover:opacity-100 group-has-[summary:focus-visible]/row:translate-x-0 group-has-[summary:hover]/row:translate-x-0 group-has-[summary:focus-visible]/row:opacity-100 group-has-[summary:hover]/row:opacity-100 motion-safe:translate-x-1 motion-safe:transition-[opacity,transform] motion-safe:duration-200 [@media(hover:none)]:translate-x-0 [@media(hover:none)]:opacity-100"
            >
              {[
                { label: 'New chat', href: '/conversations/new', Icon: SquarePen },
                { label: 'New Journey', href: '/quality-journeys/new', Icon: Route },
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
            </div>
          </div>
        )
      })}
    </div>
  )
}

function NewChatLink({
  area,
  projectId,
  projectCount,
}: {
  area: SidebarArea
  projectId?: string
  projectCount: number
}) {
  if (area !== 'chats' || projectCount > 0) return null
  return (
    <div className="space-y-px">
      <Link className={navLinkClass} href={projectScopedHref('/conversations/new', projectId)}>
        <SquarePen className="size-4" aria-hidden="true" /> New chat
      </Link>
      <Link className={navLinkClass} href={projectScopedHref('/quality-journeys/new', projectId)}>
        <Route className="size-4" aria-hidden="true" /> New Journey
      </Link>
    </div>
  )
}

function SectionLinks({
  area,
  sections,
  pathname,
  projectId,
}: {
  area: SidebarArea
  sections: NavigationSection[]
  pathname: string
  projectId?: string
}) {
  const [, , , system] = sections
  const renderItem = (item: NavigationCommandItem) => (
    <SidebarNavItem key={item.href} item={item} pathname={pathname} projectId={projectId} />
  )
  if (area === 'integrations') {
    return <>{integrationNavigationItems.map(renderItem)}</>
  }

  if (area === 'workspace') {
    return <WorkspaceNavigation sections={sections} pathname={pathname} projectId={projectId} />
  }
  return (
    <NavigationSections
      sections={[{ label: 'Preferences', items: system.items.filter(item => item.href !== '/projects') }]}
      renderItem={renderItem}
    />
  )
}

function SidebarSection({
  area,
  sections,
  pathname,
  projectId,
  children,
}: {
  area: SidebarArea
  sections: NavigationSection[]
  pathname: string
  projectId?: string
  children: ReactNode
}) {
  const chats = area === 'chats'
  return (
    <nav
      className="flex min-h-0 flex-1 flex-col"
      aria-label={chats ? 'Recent chats and Journeys by project' : 'Section navigation'}
    >
      {chats ? (
        <>
          <h2 className="shrink-0 px-4 pb-1 pt-3 text-[15px] font-medium text-muted-foreground">Projects</h2>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">{children}</div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
          <SectionLinks area={area} sections={sections} pathname={pathname} projectId={projectId} />
        </div>
      )}
    </nav>
  )
}

function SidebarRailLink({
  item: { id, label, href, Icon },
  area,
  projectId,
}: {
  item: (typeof areas)[number]
  area: SidebarArea
  projectId?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href={projectScopedHref(href, projectId)}
            aria-label={label}
            aria-current={area === id ? 'true' : undefined}
            className="app-focus grid size-9 place-items-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=true]:bg-accent aria-[current=true]:text-foreground"
            data-area={id}
          />
        }
      >
        <Icon className="size-[1.15rem]" strokeWidth={1.8} aria-hidden="true" />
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
        <Icon aria-hidden="true" />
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
  providerRunsEnabled,
}: {
  area: SidebarArea
  projectId?: string
  collapsed: boolean
  providerRunsEnabled: boolean
}) {
  return (
    <TooltipProvider delay={150}>
      <nav
        aria-label="App sections"
        className="flex w-[3.25rem] shrink-0 flex-col items-center gap-1 border-r border-border/35 bg-background py-3"
      >
        {areas.slice(0, 3).map(item => (
          <SidebarRailLink key={item.id} item={item} area={area} projectId={projectId} />
        ))}
        {collapsed && (
          <NavCommand
            variant="icon"
            projectId={projectId}
            className="size-9 text-muted-foreground"
            providerRunsEnabled={providerRunsEnabled}
          />
        )}
        <div className="mt-auto flex flex-col items-center gap-1">
          <SidebarRailLink item={areas[3]} area={area} projectId={projectId} />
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
    variant: 'outline',
    className: 'absolute left-[3.75rem] top-3 z-20 size-8 bg-card shadow-sm',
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
          <Icon aria-hidden="true" />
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
  dragWidth,
  onResize,
  onToggle,
  onResizeCommit,
  children,
}: {
  collapsed: boolean
  navigationWidth: number
  dragWidth: number | null
  onResize: (width: number) => void
  onToggle: () => void
  onResizeCommit: (width: number) => void
  children: ReactNode
}) {
  return (
    <>
      {collapsed && <SidebarToggle collapsed onToggle={onToggle} />}
      <div
        id={navigationPaneId}
        inert={collapsed}
        data-collapsed={collapsed}
        data-resizing={dragWidth !== null}
        className="group/navigation relative h-full motion-safe:transition-[width] motion-safe:ease-in-out motion-safe:[transition-duration:220ms] motion-safe:data-[resizing=true]:transition-none"
        style={{ width: collapsed ? '3rem' : navigationWidth }}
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
            className="@container absolute inset-y-0 right-0 flex flex-col border-r border-border/35 group-data-[collapsed=true]/navigation:opacity-0 motion-safe:transition-opacity motion-safe:ease-in-out motion-safe:[transition-duration:220ms]"
            style={{ width: navigationWidth }}
          >
            {children}
          </div>
        </div>
      </div>
    </>
  )
}

function SidebarRecentSearch({
  projects,
  projectId,
  recentItems,
  sort,
}: {
  projectId?: string
  projects: NonNullable<ProjectNavigationProps['projects']>
  recentItems: NonNullable<AppSidebarProps['recentItems']>
  sort: 'recent' | 'title'
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const term = query.trim().toLocaleLowerCase()
  const scopedProjects = projectId ? projects.filter(project => project.id === projectId) : projects
  const hasRecent = scopedProjects.some(project => Boolean(recentItems[project.id]?.length))
  const groups = scopedProjects.flatMap(project => {
    const nameMatches = project.displayName.toLocaleLowerCase().includes(term)
    const matches = (recentItems[project.id] ?? []).filter(
      item => nameMatches || item.title.toLocaleLowerCase().includes(term),
    )
    if (!matches.length) return []
    return [
      { project, matches: sort === 'title' ? matches.toSorted((a, b) => a.title.localeCompare(b.title)) : matches },
    ]
  })

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (next) setQuery('')
        setOpen(next)
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 rounded-xl"
            aria-label={workspaceHistoryLabel}
          />
        }
      >
        <Search aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" initialFocus={input} aria-label={workspaceHistoryLabel} className="w-80 p-2">
        <form
          action="/conversations/search"
          onSubmit={event => {
            if (!projectId) event.preventDefault()
          }}
        >
          {projectId && <input type="hidden" name="project" value={projectId} />}
          <Input
            ref={input}
            className="focus-visible:outline-muted-foreground/60"
            type="search"
            name="q"
            autoComplete="off"
            maxLength={workspaceHistoryQueryLimit}
            aria-label="Search recent chats and Journeys"
            placeholder="Search recent chats and Journeys"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          <button type="submit" hidden />
        </form>
        <div className="mt-1 max-h-[min(20rem,50dvh)] overflow-y-auto">
          {groups.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted-foreground" role="status">
              {hasRecent && term
                ? 'No recent matches. Search full history for older items.'
                : 'No recent chats or Journeys.'}
            </p>
          )}
          {groups.map(({ project, matches }) => (
            <section key={project.id} aria-label={project.displayName}>
              <h3 className="px-2 py-1 text-xs font-semibold text-muted-foreground">{project.displayName}</h3>
              {matches.map(item => (
                <RecentItemLink key={item.id} item={item} projectId={project.id} onNavigate={() => setOpen(false)} />
              ))}
            </section>
          ))}
        </div>
        {scopedProjects.length > 0 && (
          <div className="mt-2 space-y-1 border-t border-border pt-2">
            {scopedProjects.map(project => (
              <Link
                key={project.id}
                href={workspaceHistoryHref(project.id, query)}
                className={navLinkClass}
                onNavigate={() => setOpen(false)}
              >
                Search full history{scopedProjects.length > 1 ? ' · ' + project.displayName : ''}
              </Link>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export default function AppSidebar({
  providerRunsEnabled = false,
  projects = emptyNavigationProjects,
  cookieProjectId,
  recentItems = emptyRecentItems,
}: AppSidebarProps) {
  const { pathname, projectId, sections } = useProjectNavigationState({
    providerRunsEnabled,
    projects,
    cookieProjectId,
  })
  const area = currentNavigationArea(pathname)
  const { navigationCollapsed: collapsed, navigationWidth: savedWidth } = useSidebarPreferences()
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const navigationWidth = dragWidth ?? savedWidth
  const [sort, setSort] = useState<'recent' | 'title'>('recent')
  const chats = area === 'chats'

  function toggleNavigation() {
    saveSidebarPreferences({ navigationCollapsed: !collapsed })
    const nextToggleId = collapsed ? navigationToggleId : navigationExpandId
    requestAnimationFrame(() => document.getElementById(nextToggleId)?.focus({ preventScroll: true }))
  }

  return (
    <aside className="sticky top-0 z-40 hidden h-dvh shrink-0 lg:flex" data-persistent-navigation>
      <SidebarRail area={area} projectId={projectId} collapsed={collapsed} providerRunsEnabled={providerRunsEnabled} />
      <SidebarPane
        collapsed={collapsed}
        navigationWidth={navigationWidth}
        dragWidth={dragWidth}
        onResize={setDragWidth}
        onToggle={toggleNavigation}
        onResizeCommit={width => {
          saveSidebarPreferences({ navigationWidth: width })
          setDragWidth(null)
        }}
      >
        <div className="shrink-0 space-y-1 border-b border-border/35 px-2.5 pb-2 pt-1.5">
          <div className="flex h-8 items-center justify-between">
            <Link
              href={projectScopedHref('/', projectId)}
              className="app-focus rounded-lg"
              aria-label="AppraiseJS home"
            >
              <Logo compact />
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
                  <SidebarRecentSearch
                    projects={projects}
                    projectId={projectId}
                    recentItems={recentItems}
                    sort={sort}
                  />
                </>
              )}
              <SidebarToggle onToggle={toggleNavigation} />
            </div>
          </div>
          <NewChatLink area={area} projectId={projectId} projectCount={projects.length} />
          {!chats && (
            <div className="flex items-center gap-1">
              <ProjectSelector
                projects={projects}
                cookieProjectId={cookieProjectId}
                className="h-8 min-w-0 flex-1 text-xs"
              />
              <NavCommand variant="icon" projectId={projectId} providerRunsEnabled={providerRunsEnabled} />
            </div>
          )}
        </div>
        <SidebarSection area={area} sections={sections} pathname={pathname} projectId={projectId}>
          <RecentItems
            projects={projects}
            recentItems={recentItems}
            projectId={projectId}
            pathname={pathname}
            sort={sort}
          />
        </SidebarSection>
      </SidebarPane>
    </aside>
  )
}
