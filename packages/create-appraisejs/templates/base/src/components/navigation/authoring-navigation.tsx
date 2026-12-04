'use client'

import { ChevronRight, FileText, Folder, Layers3, ListChecks, Plus, ScanLine } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import { getAuthoringNavigation } from '@/actions/authoring/authoring-actions'
import { Input } from '@/components/ui/input'
import { authoringHref, withAuthoringReturn } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'
import type { AuthoringModule } from '@/services/authoring/authoring-browser'

const itemClass =
  'app-nav-item app-focus flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1 text-sm hover:bg-muted lg:min-h-8'
const categories = [
  { label: 'Test suites', view: 'suites', Icon: Layers3 },
  { label: 'Test scenarios', view: undefined, Icon: FileText },
  { label: 'Locators', view: 'locators', Icon: ScanLine },
] as const

export default function AuthoringNavigation({ projectId, onNavigate }: { projectId: string; onNavigate?: () => void }) {
  const pathname = usePathname()
  const params = useSearchParams()
  const activeModule = pathname === '/authoring' ? (params.get('module') ?? undefined) : undefined
  const activeView = params.get('view') ?? undefined
  const [modules, setModules] = useState<AuthoringModule[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState<{ from?: string; module: string | null }>()
  useEffect(() => {
    let current = true
    getAuthoringNavigation(projectId).then(
      rows => {
        if (current) {
          setModules(rows)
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
  }, [projectId, pathname])

  const expanded = selection && selection.from === activeModule ? selection.module : (activeModule ?? modules?.[0]?.id)
  const term = query.trim().toLocaleLowerCase()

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
        <Link
          className={itemClass}
          href={withProjectScope('/test-runs', projectId)}
          onClick={onNavigate}
          aria-current={pathname === '/test-runs' ? 'page' : undefined}
        >
          <ListChecks className="size-4" aria-hidden="true" /> Test Runs
        </Link>
        <Link
          className={itemClass}
          href={withProjectScope('/reports', projectId)}
          onClick={onNavigate}
          aria-current={pathname === '/reports' ? 'page' : undefined}
        >
          <FileText className="size-4" aria-hidden="true" /> Reports
        </Link>
      </nav>
      <div className="flex items-center justify-between border-t pt-1">
        <h2 className="px-2.5 text-xs font-semibold text-muted-foreground">Modules</h2>
        <Link
          href={withAuthoringReturn(withProjectScope('/modules/create', projectId), authoringHref(projectId))}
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
      {failed && <p className="px-2 text-xs text-muted-foreground">Couldn’t load modules.</p>}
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
                <Link className={itemClass} onClick={onNavigate} href={authoringHref(projectId, { module: module.id })}>
                  <Folder className="size-4" aria-hidden="true" /> {module.label}
                </Link>
                {matchesSuites.map(suite => (
                  <Link
                    className={itemClass + ' ml-3'}
                    key={suite.id}
                    onClick={onNavigate}
                    href={authoringHref(projectId, { module: module.id, suite: suite.id })}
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
              <button
                type="button"
                className={itemClass + ' w-full text-left'}
                aria-expanded={expanded === module.id}
                onClick={() => setSelection({ from: activeModule, module: expanded === module.id ? null : module.id })}
              >
                <ChevronRight
                  className="size-3.5 shrink-0 transition-transform [[aria-expanded=true]>&]:rotate-90"
                  aria-hidden="true"
                />
                <Folder className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate" title={module.label}>
                  {module.label}
                </span>
              </button>
              {expanded === module.id && (
                <ul aria-label={module.label} className="ml-4 border-l pl-1">
                  {categories.map(({ label, view, Icon }) => (
                    <li key={label}>
                      <Link
                        className={itemClass}
                        onClick={onNavigate}
                        aria-current={activeModule === module.id && activeView === view ? 'page' : undefined}
                        href={authoringHref(projectId, { module: module.id, view })}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" /> {label}
                        {view === undefined && (
                          <span className="ml-auto text-xs text-muted-foreground">{module.scenarioCount}</span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
