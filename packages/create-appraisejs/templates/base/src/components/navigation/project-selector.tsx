'use client'

import { Check, ChevronsUpDown, Folder, Plus, Settings } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useState, useTransition } from 'react'
import { selectTargetProjectAction } from '@/actions/target-project/target-project-actions'
import RegisterProjectDialog from '@/components/projects/register-project-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { toast } from '@/hooks/use-toast'
import { authoringReturnTo } from '@/lib/authoring-location'
import { playwrightExportPath } from '@/lib/project-export/playwright-export-links'
import { withProjectScope } from '@/lib/project-scope'
import { leavePage } from '@/lib/unsaved-changes'
import { cn } from '@/lib/utils'
import { resolveNavigationProjectId, type ProjectNavigationProps } from './project-navigation-helpers'

const COLLECTION_ROUTES = new Set([
  'authoring',
  'environments',
  'locator-groups',
  'locators',
  'modules',
  'reports',
  'tags',
  'step-definitions',
  'template-test-cases',
  'test-cases',
  'test-runs',
  'test-suites',
])

function equivalentProjectRoute(pathname: string) {
  if (pathname === '/collaboration/export-ci/setup' || pathname === '/collaboration/setup-ci')
    return playwrightExportPath
  const [segment] = pathname.split('/').filter(Boolean)
  if (segment === 'quality-journeys' || segment === 'conversations') return `/${segment}/new`
  return segment && COLLECTION_ROUTES.has(segment) ? `/${segment}` : pathname
}

export default function ProjectSelector({
  projects,
  cookieProjectId,
  className,
  composer = false,
  onNavigate,
}: {
  projects: NonNullable<ProjectNavigationProps['projects']>
  cookieProjectId?: string
  className?: string
  composer?: boolean
  onNavigate?: () => void
}) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { push } = useRouter()
  const [isPending, startTransition] = useTransition()
  const [registerOpen, setRegisterOpen] = useState(false)
  const activeProjectId = resolveNavigationProjectId(projects, searchParams.get('project'), cookieProjectId)
  const activeProject = projects.find(project => project.id === activeProjectId)

  function switchProject(targetProjectId: string) {
    startTransition(async () => {
      const response = await selectTargetProjectAction({ targetProjectId })
      const fromAuthoring =
        activeProjectId &&
        /^(\/test-cases|\/test-suites|\/locators)\//.test(pathname) &&
        authoringReturnTo(searchParams.get('back'), activeProjectId)
      if (!response.success) {
        toast({ title: 'Project selection failed', description: response.message, variant: 'destructive' })
        return
      }
      onNavigate?.()
      push(withProjectScope(fromAuthoring ? '/authoring' : equivalentProjectRoute(pathname), targetProjectId))
    })
  }

  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant={composer ? 'ghost' : 'outline'}
              size="sm"
              disabled={isPending}
              className={cn(
                'h-full min-w-0 flex-1',
                composer ? 'justify-start px-2 text-xs' : 'justify-between gap-1.5 px-2',
              )}
              aria-label={
                composer
                  ? `Switch project: ${activeProject?.displayName ?? 'Select project'}`
                  : `Active project: ${activeProject?.displayName ?? 'Select project'}`
              }
            />
          }
        >
          {composer && <Folder className="shrink-0 text-primary" aria-hidden="true" />}
          <span title={activeProject?.displayName} className={cn('min-w-0 truncate text-left', !composer && 'flex-1')}>
            {activeProject?.displayName ?? 'Select project'}
          </span>
          <ChevronsUpDown aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side={composer ? 'top' : 'bottom'} className="w-64 max-w-[calc(100vw-2rem)]">
          {projects.map(project => (
            <DropdownMenuItem
              key={project.id}
              aria-current={project.id === activeProjectId ? 'true' : undefined}
              onClick={() => project.id !== activeProjectId && leavePage(() => switchProject(project.id))}
              aria-label={project.displayName}
              title={project.canonicalPath}
            >
              <Folder aria-hidden="true" />
              <span className="min-w-0 flex-1 py-0.5">
                <span className="block truncate font-medium">{project.displayName}</span>
                {project.description && (
                  <span className="block truncate text-xs text-muted-foreground">{project.description}</span>
                )}
              </span>
              {project.id === activeProjectId && <Check aria-hidden="true" />}
            </DropdownMenuItem>
          ))}
          {!composer && (
            <>
              {projects.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuItem onClick={() => setRegisterOpen(true)}>
                <Plus aria-hidden="true" /> New project
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {!composer && activeProject && (
        <Button
          variant="ghost"
          size="icon"
          nativeButton={false}
          className="size-7 shrink-0"
          aria-label="Project settings"
          title="Project settings"
          render={<Link onNavigate={onNavigate} href={withProjectScope('/projects?configure=1', activeProject.id)} />}
        >
          <Settings aria-hidden="true" />
        </Button>
      )}
      {!composer && (
        <>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            onClick={() => setRegisterOpen(true)}
            aria-label="New project"
            title="New project"
          >
            <Plus aria-hidden="true" />
          </Button>
          <RegisterProjectDialog
            open={registerOpen}
            onOpenChange={setRegisterOpen}
            hideTrigger
            // The first project continues to a first Journey, as it does from Projects.
            onRegistered={
              projects.length ? undefined : projectId => push(withProjectScope('/quality-journeys/new', projectId))
            }
          />
        </>
      )}
    </div>
  )
}
