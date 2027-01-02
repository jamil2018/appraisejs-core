'use client'

import { useParkComposerDraft } from './composer-draft'

import { Check, ChevronsUpDown, Folder, Plus, Settings } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import { recentProjectIds, resumePath } from './project-resume'
import EditProjectDialog from '@/components/projects/edit-project-dialog'
import RegisterProjectDialog from '@/components/projects/register-project-dialog'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { authoringReturnTo } from '@/lib/authoring-location'
import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'
import { withProjectScope } from '@/lib/project-scope'
import { leavePage } from '@/lib/unsaved-changes'
import { cn } from '@/lib/utils'
import { resolveNavigationProjectId, type ProjectNavigationProps } from './project-navigation-helpers'

const COLLECTION_ROUTES = new Set([
  'actions',
  'authoring',
  'environments',
  'locator-groups',
  'locators',
  'modules',
  'reports',
  'tags',
  'template-test-cases',
  'test-cases',
  'test-runs',
  'test-suites',
])

function equivalentProjectRoute(pathname: string) {
  if (pathname === '/collaboration/export-ci/setup' || pathname === '/collaboration/setup-ci')
    return playwrightExportPath
  if (pathname === '/projects') return '/projects?configure=1'
  const [segment] = pathname.split('/').filter(Boolean)
  if (segment === 'quality-journeys' || segment === 'conversations') return `/${segment}/new`
  return segment && COLLECTION_ROUTES.has(segment) ? `/${segment}` : pathname
}

export default function ProjectSelector({
  projects,
  cookieProjectId,
  className,
  compact = false,
  onNavigate,
}: {
  projects: NonNullable<ProjectNavigationProps['projects']>
  cookieProjectId?: string
  className?: string
  compact?: boolean
  onNavigate?: () => void
}) {
  const park = useParkComposerDraft()
  const trigger = useRef<HTMLButtonElement>(null)
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { push } = useRouter()
  const [isPending, startTransition] = useTransition()
  const [registerOpen, setRegisterOpen] = useState(false)
  const activeProjectId = resolveNavigationProjectId(projects, searchParams.get('project'), cookieProjectId)
  const activeProject = projects.find(project => project.id === activeProjectId)

  const [open, setOpen] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const recentProjects = recent.flatMap(id => projects.filter(project => project.id === id))
  const others = projects.filter(project => !recent.includes(project.id))
  const label = activeProject?.displayName ?? 'Select project'

  function navigate(href: string) {
    setOpen(false)
    leavePage(() => {
      park?.()
      onNavigate?.()
      startTransition(() => push(href))
    })
  }

  function switchProject(targetProjectId: string) {
    if (activeProjectId === targetProjectId) {
      setOpen(false)
      return
    }
    const fromAuthoring =
      activeProjectId &&
      /^\/(test-cases|test-suites|locators)\//.test(pathname) &&
      authoringReturnTo(searchParams.get('back'), activeProjectId)
    const fallback = fromAuthoring ? '/authoring' : equivalentProjectRoute(pathname)
    navigate(withProjectScope(resumePath(targetProjectId, fallback), targetProjectId))
  }

  function group(title: string, items: typeof projects) {
    if (!items.length) return null
    return (
      <CommandGroup heading={title}>
        {items.map(project => (
          <CommandItem
            key={project.id}
            value={project.id}
            keywords={[project.displayName, project.canonicalPath, project.description ?? '']}
            aria-label={project.displayName}
            aria-current={project.id === activeProjectId ? 'true' : undefined}
            onSelect={() => switchProject(project.id)}
            title={project.canonicalPath}
          >
            <Folder aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{project.displayName}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {project.description || project.canonicalPath}
              </span>
            </span>
            {project.id === activeProjectId && <Check aria-hidden="true" />}
            <EditProjectDialog
              project={project}
              title={`Settings for ${project.displayName}`}
              popover
              selector
              active={project.id === activeProjectId}
              onSaved={() => setOpen(false)}
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="app-focus ml-auto size-8 shrink-0"
                  aria-label={`Project settings for ${project.displayName}`}
                  title={`Settings for ${project.displayName}`}
                  onClick={event => event.stopPropagation()}
                  onPointerDown={event => event.stopPropagation()}
                  onKeyDown={event => event.stopPropagation()}
                >
                  <Settings aria-hidden="true" />
                </Button>
              }
            />
          </CommandItem>
        ))}
      </CommandGroup>
    )
  }

  return (
    <div className={cn('min-w-0', className)}>
      <Popover
        open={open}
        onOpenChange={next => {
          if (next) setRecent(recentProjectIds())
          setOpen(next)
        }}
      >
        <PopoverTrigger
          render={
            <Button
              ref={trigger}
              variant={compact ? 'ghost' : 'outline'}
              size="sm"
              disabled={isPending}
              className={compact ? 'size-9 rounded-xl' : 'h-full w-full justify-start gap-2 px-2.5'}
              aria-label={'Active project: ' + label}
              title={label}
            />
          }
        >
          <Folder aria-hidden="true" className="shrink-0 text-primary" />
          {!compact && (
            <>
              <span className="min-w-0 flex-1 truncate text-left">{label}</span>
              <ChevronsUpDown className="text-muted-foreground" aria-hidden="true" />
            </>
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side={compact ? 'right' : 'bottom'}
          className="w-80 max-w-[calc(100vw-2rem)] overflow-hidden p-0"
          aria-label="Switch project"
        >
          <Command label="Search projects">
            <CommandInput placeholder="Search projects…" />
            <CommandList className="max-h-[min(22rem,calc(var(--available-height)-8rem))]">
              <CommandEmpty>No matching projects</CommandEmpty>
              {group('Recent', recentProjects)}
              {group(recentProjects.length ? 'Other projects' : 'Projects', others)}
            </CommandList>
          </Command>
          <div className="grid gap-0.5 border-t p-1">
            <Button
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => {
                setOpen(false)
                leavePage(() => setRegisterOpen(true))
              }}
            >
              <Plus aria-hidden="true" />
              New project
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <RegisterProjectDialog
        open={registerOpen}
        onOpenChange={setRegisterOpen}
        finalFocus={trigger}
        hideTrigger
        onRegistered={id => {
          park?.()
          onNavigate?.()
          push(withProjectScope('/quality-journeys/new', id))
        }}
      />
    </div>
  )
}
