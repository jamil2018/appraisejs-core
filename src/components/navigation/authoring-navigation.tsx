'use client'

import { ChevronRight, FileText, Folder, Layers3, ListChecks, Pencil, Plus, ScanLine, Trash2 } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { deleteModuleAction } from '@/actions/modules/module-actions'
import { getAuthoringNavigation } from '@/actions/authoring/authoring-actions'
import DeletePrompt from '@/components/user-prompt/delete-prompt'
import { toast } from '@/hooks/use-toast'
import { Input } from '@/components/ui/input'
import { withProjectScope } from '@/lib/project-scope'
import { authoringHref, withAuthoringReturn } from '@/lib/authoring-location'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import type { AuthoringModule } from '@/services/authoring/authoring-browser'

import type { AuthoringNavigationSeed } from './project-navigation-helpers'

// Keep a few project snapshots in this tab for remounts. Each mount still reads
// current data unless the server already supplied it for this route.
const moduleSnapshots = new Map<string, AuthoringModule[]>()
const moduleSnapshotLimit = 12

function rememberModules(projectId: string, modules: AuthoringModule[] | null) {
  moduleSnapshots.delete(projectId)
  if (!modules) return
  moduleSnapshots.set(projectId, modules)
  if (moduleSnapshots.size > moduleSnapshotLimit) {
    const oldest = moduleSnapshots.keys().next()
    if (!oldest.done) moduleSnapshots.delete(oldest.value)
  }
}

const itemClass =
  'app-nav-item app-focus flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1 text-sm hover:bg-muted lg:min-h-8'
const categories = [
  { label: 'Test suites', view: 'suites', Icon: Layers3 },
  { label: 'Test scenarios', view: undefined, Icon: FileText },
  { label: 'Locators', view: 'locators', Icon: ScanLine },
] as const

const actionClass =
  'app-focus grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground'

function ModuleNavRow({
  children,
  label,
  editHref,
  onNavigate,
  onDelete,
}: {
  children: ReactNode
  label: string
  editHref: string
  onNavigate?: () => void
  onDelete: () => void
}) {
  return (
    <div className="group/module-row flex min-w-0 items-center">
      {children}
      <div className="flex shrink-0 items-center opacity-0 transition-opacity group-focus-within/module-row:opacity-100 group-hover/module-row:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
        <Link
          href={editHref}
          prefetch={false}
          className={actionClass}
          aria-label={`Edit module ${label}`}
          title="Edit module"
          onClick={onNavigate}
        >
          <Pencil className="size-3.5" aria-hidden="true" />
        </Link>
        <button
          type="button"
          className={actionClass}
          aria-label={`Delete module ${label}`}
          title="Delete module"
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

export default function AuthoringNavigation({
  projectId,
  onNavigate,
  seed,
}: {
  projectId: string
  onNavigate?: () => void
  seed?: AuthoringNavigationSeed
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const onAuthoring = pathname === '/authoring'
  const onModuleExecution = /^\/(test-runs|reports)(\/|$)/.test(pathname)
  const activeModule = onAuthoring || onModuleExecution ? (params.get('module') ?? undefined) : undefined
  const activeView = params.get('view') ?? undefined
  const [modules, setModules] = useState<AuthoringModule[] | null>(
    () => seed?.modules ?? moduleSnapshots.get(projectId) ?? null,
  )
  const usedSeed = useRef<AuthoringNavigationSeed>(undefined)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [moduleToDelete, setModuleToDelete] = useState<AuthoringModule | null>(null)
  const [selection, setSelection] = useState<{ from?: string; module: string | null }>()
  useEffect(() => {
    let current = true
    const currentSeed = seed?.pathname === pathname && seed !== usedSeed.current ? seed : undefined
    const request = currentSeed ? Promise.resolve(currentSeed.modules) : getAuthoringNavigation(projectId)
    request.then(
      rows => {
        if (current) {
          if (currentSeed) usedSeed.current = currentSeed
          setModules(rows)
          rememberModules(projectId, rows)
          setFailed(false)
        }
      },
      () => {
        if (current) setFailed(true)
      },
    )
    return () => {
      current = false
    }
  }, [projectId, pathname, seed])

  const expanded = selection && selection.from === activeModule ? selection.module : (activeModule ?? modules?.[0]?.id)
  const term = query.trim().toLocaleLowerCase()
  const home = authoringHref(projectId)
  const currentAuthoringHref =
    pathname === '/authoring' ? withProjectScope('/authoring?' + params.toString(), projectId) : undefined

  function moduleRow(module: AuthoringModule, content: ReactNode) {
    return (
      <ModuleNavRow
        label={module.label}
        editHref={withAuthoringReturn(
          withProjectScope('/modules/modify/' + encodeURIComponent(module.id), projectId),
          currentAuthoringHref ?? authoringHref(projectId, { module: module.id }),
        )}
        onNavigate={onNavigate}
        onDelete={() => setModuleToDelete(module)}
      >
        {content}
      </ModuleNavRow>
    )
  }

  async function deleteSelectedModule() {
    if (!moduleToDelete) return false
    const result = await deleteModuleAction([moduleToDelete.id], projectId).catch(() => null)
    if (!result?.success) {
      toast({ title: 'Couldn’t delete module', description: result?.error ?? result?.message, variant: 'destructive' })
      return false
    }

    const suiteId = pathname === '/authoring' ? params.get('suite') : null
    const rows = await getAuthoringNavigation(projectId).catch(() => null)
    setModules(rows)
    rememberModules(projectId, rows)
    setFailed(rows === null)
    toast({ title: 'Module deleted' })
    if (
      (activeModule && !rows?.some(module => module.id === activeModule)) ||
      (suiteId && !rows?.some(module => module.suites.some(suite => suite.id === suiteId)))
    ) {
      router.replace(home)
    } else {
      router.refresh()
    }
    onNavigate?.()
    return true
  }

  return (
    <section aria-label="Authoring" className="space-y-1">
      <nav aria-label="Project views" className="space-y-px">
        <Link
          className={itemClass}
          href={authoringHref(projectId)}
          onClick={onNavigate}
          aria-current={pathname === '/authoring' && !activeModule ? 'page' : undefined}
        >
          <Layers3 className="size-4" aria-hidden="true" /> All scenarios
        </Link>
      </nav>
      <div className="flex items-center justify-between border-t pt-1">
        <h2 className="px-2.5 text-xs font-semibold text-muted-foreground">Modules</h2>
        <Link
          href={withAuthoringReturn(withProjectScope('/modules/create', projectId), authoringHref(projectId))}
          prefetch={false}
          className={itemClass}
          aria-label="New module"
          onClick={onNavigate}
          title="New module"
        >
          <Plus className="size-4" aria-hidden="true" />
        </Link>
      </div>
      <Input
        type="search"
        aria-label="Find a module or suite"
        placeholder="Find a module or suite"
        value={query}
        onChange={event => setQuery(event.target.value)}
        className="h-8"
      />
      {failed && (
        <p className="px-2 text-xs text-muted-foreground" role="status">
          {modules ? 'Couldn’t refresh modules. Showing the last list for this project.' : 'Couldn’t load modules.'}
        </p>
      )}
      {!failed && modules?.length === 0 && <p className="px-2 text-xs text-muted-foreground">No modules yet.</p>}
      {!failed && modules === null && (
        <p className="px-2 text-xs text-muted-foreground" role="status">
          Loading modules…
        </p>
      )}
      {term ? (
        <ul>
          {modules?.map(module => {
            const matchesModule = module.label.toLocaleLowerCase().includes(term)
            const matchesSuites = module.suites.filter(suite =>
              (module.label + ' ' + suite.name).toLocaleLowerCase().includes(term),
            )
            if (!matchesModule && !matchesSuites.length) return null
            return (
              <li key={module.id}>
                {moduleRow(
                  module,
                  <Link
                    className={itemClass + ' min-w-0 flex-1'}
                    onClick={onNavigate}
                    href={authoringHref(projectId, { module: module.id })}
                    prefetch={false}
                  >
                    <Folder className="size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate" title={module.label}>
                      {module.label}
                    </span>
                  </Link>,
                )}
                {matchesSuites.map(suite => (
                  <Link
                    className={itemClass + ' ml-3'}
                    key={suite.id}
                    onClick={onNavigate}
                    href={authoringHref(projectId, { module: module.id, suite: suite.id })}
                    prefetch={false}
                  >
                    {module.label} / {suite.name}
                  </Link>
                ))}
              </li>
            )
          })}
        </ul>
      ) : (
        <ul>
          {modules?.map(module => (
            <li key={module.id}>
              {moduleRow(
                module,
                <button
                  type="button"
                  className={itemClass + ' min-w-0 flex-1 text-left'}
                  aria-expanded={expanded === module.id}
                  onClick={() =>
                    setSelection({ from: activeModule, module: expanded === module.id ? null : module.id })
                  }
                >
                  <ChevronRight
                    className="size-3.5 shrink-0 transition-transform [[aria-expanded=true]>&]:rotate-90"
                    aria-hidden="true"
                  />
                  <Folder className="size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 truncate" title={module.label}>
                    {module.label}
                  </span>
                </button>,
              )}
              {expanded === module.id && (
                <ul aria-label={module.label} className="ml-4 border-l pl-1">
                  {categories.map(({ label, view, Icon }) => (
                    <li key={label}>
                      <Link
                        className={itemClass}
                        onClick={onNavigate}
                        aria-current={activeModule === module.id && activeView === view ? 'page' : undefined}
                        href={authoringHref(projectId, { module: module.id, view })}
                        prefetch={false}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
                        {view === undefined && (
                          <span className="ml-auto text-xs text-muted-foreground">{module.scenarioCount}</span>
                        )}
                      </Link>
                    </li>
                  ))}
                  {[
                    { label: 'Runs', path: '/test-runs', Icon: ListChecks },
                    { label: 'Reports', path: '/reports', Icon: FileText },
                  ].map(({ label, path, Icon }) => (
                    <li key={path}>
                      <Link
                        className={itemClass}
                        onClick={onNavigate}
                        aria-current={activeModule === module.id && pathname === path ? 'page' : undefined}
                        href={moduleExecutionHref(path, projectId, module.id)}
                        prefetch={false}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      <DeletePrompt
        open={Boolean(moduleToDelete)}
        onOpenChange={open => {
          if (!open) setModuleToDelete(null)
        }}
        dialogTitle="Delete module"
        dialogDescription="Deleting a module also removes its child modules, test suites, and locators."
        confirmationText={moduleToDelete ? `Delete “${moduleToDelete.label}”?` : ''}
        deleteHandler={deleteSelectedModule}
      />
    </section>
  )
}
