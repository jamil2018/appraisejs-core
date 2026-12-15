'use client'

import { ClipboardList, FileText, ListChecks, PanelRight, Play, X } from 'lucide-react'
import Link from 'next/link'
import {
  createContext,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

import { SidebarResizeHandle } from '@/components/navigation/sidebar-resize-handle'
import {
  artifactSidebarWidth,
  saveSidebarPreferences,
  useSidebarPreferences,
} from '@/components/navigation/sidebar-preferences'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { withProjectScope } from '@/lib/project-scope'
import { journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import type {
  JourneyComposerArtifact,
  JourneyComposerArtifacts,
} from '@/services/coordinator/quality-journey-composer-artifacts'

type ArtifactScope = { journeyId: string; projectId: string }
type ArtifactRead = { data?: JourneyComposerArtifacts; failed?: boolean }
type OpenArtifact = { href: string; title: string }

const desktopQuery = '(min-width: 80rem)'
const artifactsPanelId = 'journey-artifacts-panel'
const artifactsTitleId = 'journey-artifacts-title'
const artifactViewerId = 'journey-artifact-viewer'
const groups = [
  { kind: 'brief', label: 'Brief', empty: 'No saved brief.', icon: FileText },
  { kind: 'requirements', label: 'Requirements', empty: 'No requirements yet.', icon: ClipboardList },
  { kind: 'scenarios', label: 'Scenarios', empty: 'No scenarios yet.', icon: ListChecks },
  { kind: 'runs', label: 'Runs', empty: 'No test runs yet.', icon: Play },
  { kind: 'reports', label: 'Reports', empty: 'No reports yet.', icon: FileText },
] as const

const ArtifactsContext = createContext<{
  desktop: boolean
  mobileOpen: boolean
  setMobileOpen: (open: boolean) => void
  read: ArtifactRead
  artifact: OpenArtifact | null
  visibleArtifactTrigger: () => HTMLAnchorElement | undefined
  openArtifact: (artifact: OpenArtifact, trigger: HTMLAnchorElement | null) => void
  closeArtifact: () => void
} | null>(null)

function subscribeToDesktopWidth(notify: () => void) {
  const query = window.matchMedia(desktopQuery)
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}

function subscribeToViewportWidth(notify: () => void) {
  window.addEventListener('resize', notify)
  return () => window.removeEventListener('resize', notify)
}

async function fetchJourneyArtifacts(url: string): Promise<JourneyComposerArtifacts | null> {
  try {
    const response = await fetch(url, { cache: 'no-store' })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

function useArtifactRead({ journeyId, projectId }: ArtifactScope, visible: boolean) {
  const [read, setRead] = useState<ArtifactRead>({})
  const url = withProjectScope(`/api/quality-journeys/${encodeURIComponent(journeyId)}/artifacts`, projectId)

  useEffect(() => {
    if (!visible) return
    let disposed = false
    let inFlight = false
    async function load() {
      if (disposed || document.visibilityState !== 'visible' || inFlight) return
      inFlight = true
      const data = await fetchJourneyArtifacts(url)
      if (!disposed) {
        setRead(previous => (data ? { data } : { ...previous, failed: true }))
      }
      inFlight = false
    }
    void load()
    const timer = setInterval(load, 10_000)
    document.addEventListener('visibilitychange', load)
    return () => {
      // Let pending reads settle without surfacing a cleanup AbortError during navigation.
      disposed = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [url, visible])
  return read
}

export function JourneyArtifactsLayout({ scope, children }: { scope: ArtifactScope; children: ReactNode }) {
  const desktop = useSyncExternalStore(
    subscribeToDesktopWidth,
    () => window.matchMedia(desktopQuery).matches,
    () => false,
  )
  const [mobileOpen, setMobileOpen] = useState(false)
  const [artifact, setArtifact] = useState<OpenArtifact | null>(null)
  const [closing, setClosing] = useState(false)
  const artifactTrigger = useRef<HTMLAnchorElement>(null)
  const restoreDesktopFocus = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const desktopListOpen = !artifact
  const read = useArtifactRead(scope, desktop || mobileOpen)

  useLayoutEffect(() => {
    if (!desktopListOpen || !restoreDesktopFocus.current) return
    restoreDesktopFocus.current = false
    if (desktop) {
      const trigger = artifactTrigger.current
      const target = trigger?.getClientRects().length ? trigger : document.getElementById(artifactsTitleId)
      target?.focus({ preventScroll: true })
    }
  }, [desktop, desktopListOpen])

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current)
    },
    [],
  )

  function closeArtifact() {
    if (!desktop) {
      setArtifact(null)
      return
    }
    if (closing) return
    const finishClose = () => {
      closeTimer.current = null
      restoreDesktopFocus.current = true
      setArtifact(null)
      setClosing(false)
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishClose()
    } else {
      setClosing(true)
      closeTimer.current = setTimeout(finishClose, 340)
    }
  }

  return (
    <ArtifactsContext.Provider
      value={{
        desktop,
        mobileOpen,
        setMobileOpen,
        read,
        artifact: closing ? null : artifact,
        visibleArtifactTrigger: () => {
          const trigger = artifactTrigger.current
          return trigger?.getClientRects().length ? trigger : undefined
        },
        openArtifact: (next, trigger) => {
          if (closeTimer.current) clearTimeout(closeTimer.current)
          closeTimer.current = null
          setClosing(false)
          if (trigger) artifactTrigger.current = trigger
          setArtifact(next)
        },
        closeArtifact,
      }}
    >
      {children}
      <aside
        aria-labelledby={artifactsTitleId}
        className="my-4 mr-5 hidden min-h-0 w-[clamp(16rem,21vw,24rem)] shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-card xl:data-[open=true]:flex"
        data-open={desktopListOpen}
        id={artifactsPanelId}
      >
        <h2 id={artifactsTitleId} tabIndex={-1} className="border-b border-border px-4 py-3 text-sm font-semibold">
          Journey artifacts
        </h2>
        <ArtifactGroups read={read} />
      </aside>
      {desktop && (
        <ArtifactViewerSidebar artifact={artifact} expanded={!!artifact && !closing} onClose={closeArtifact} />
      )}
    </ArtifactsContext.Provider>
  )
}

export function JourneyArtifactsControl() {
  const artifacts = use(ArtifactsContext)
  if (!artifacts) return null

  return (
    <Sheet open={!artifacts.desktop && artifacts.mobileOpen} onOpenChange={artifacts.setMobileOpen}>
      <SheetTrigger render={<Button className="xl:hidden" size="sm" type="button" variant="outline" />}>
        <PanelRight aria-hidden="true" />
        Journey artifacts
      </SheetTrigger>
      <SheetContent className="gap-0 p-0 data-[nested-dialog-open]:invisible max-sm:max-w-none">
        <SheetTitle className="border-b border-border p-4 pr-16">Journey artifacts</SheetTitle>
        <ArtifactGroups read={artifacts.read} />
        <ArtifactViewerSheet />
      </SheetContent>
    </Sheet>
  )
}

function ArtifactViewerSidebar({
  artifact,
  expanded,
  onClose,
}: {
  artifact: OpenArtifact | null
  expanded: boolean
  onClose: () => void
}) {
  const { viewerWidth } = useSidebarPreferences()
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const viewportWidth = useSyncExternalStore(
    subscribeToViewportWidth,
    () => window.innerWidth,
    () => 1280,
  )
  const minWidth = artifactSidebarWidth.min
  const maxWidth = Math.max(minWidth, Math.min(artifactSidebarWidth.max, Math.round(viewportWidth * 0.42)))
  const width = Math.max(minWidth, Math.min(maxWidth, dragWidth ?? viewerWidth ?? Math.round(viewportWidth * 0.29)))
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (expanded) closeButton.current?.focus({ preventScroll: true })
  }, [expanded])

  return (
    <aside
      aria-label="Artifact viewer"
      className="group/viewer relative hidden min-h-0 min-w-0 max-w-full shrink-0 overflow-x-clip motion-safe:transition-[width] motion-safe:ease-in-out motion-safe:[transition-duration:220ms] motion-safe:data-[resizing=true]:transition-none motion-safe:data-[expanded=false]:[transition-delay:120ms] xl:flex"
      data-expanded={expanded}
      data-resizing={dragWidth !== null}
      id={artifactViewerId}
      inert={!expanded}
      aria-hidden={!expanded}
      style={{ width: expanded ? width : 0 }}
    >
      {expanded && (
        <SidebarResizeHandle
          side="right"
          controls={artifactViewerId}
          width={width}
          minWidth={minWidth}
          maxWidth={maxWidth}
          onResize={setDragWidth}
          onResizeCommit={width => {
            saveSidebarPreferences({ viewerWidth: width })
            setDragWidth(null)
          }}
        />
      )}
      <div className="absolute inset-0 overflow-clip bg-card">
        <div
          className="absolute inset-y-0 right-0 flex max-w-full flex-col border-l border-border opacity-0 group-data-[expanded=true]/viewer:opacity-100 motion-safe:transition-opacity motion-safe:[transition-delay:220ms] motion-safe:[transition-duration:120ms] motion-safe:group-data-[expanded=false]/viewer:[transition-delay:0ms]"
          style={{ width }}
        >
          {artifact && (
            <>
              <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{artifact.title}</h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Close artifact viewer"
                  onClick={onClose}
                  onKeyDown={event => {
                    if (event.key === 'Escape') onClose()
                  }}
                  ref={closeButton}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <ArtifactSwitcher artifact={artifact} />
              <ArtifactFrame artifact={artifact} />
            </>
          )}
        </div>
      </div>
    </aside>
  )
}

function ArtifactViewerSheet() {
  const artifacts = use(ArtifactsContext)
  const title = useRef<HTMLHeadingElement>(null)
  if (!artifacts) return null
  const { artifact, visibleArtifactTrigger, closeArtifact, desktop } = artifacts

  return (
    <Sheet
      open={!!artifact && !desktop}
      onOpenChange={open => {
        if (!open) closeArtifact()
      }}
    >
      <SheetContent
        className="min-w-0 max-w-[100dvw] gap-0 overflow-hidden bg-card p-0 sm:max-w-xl"
        initialFocus={title}
        finalFocus={() => visibleArtifactTrigger() ?? true}
      >
        <SheetTitle ref={title} tabIndex={-1} className="break-words border-b border-border p-4 pr-16">
          {artifact?.title ?? 'Artifact viewer'}
        </SheetTitle>
        {artifact && (
          <>
            <ArtifactSwitcher artifact={artifact} />
            <ArtifactFrame artifact={artifact} />
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function ArtifactSwitcher({ artifact }: { artifact: OpenArtifact }) {
  const view = use(ArtifactsContext)
  const data = view?.read.data
  if (!view || !data || groups.flatMap(({ kind }) => data[kind]).length < 2) return null
  return (
    <label className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2 text-xs text-muted-foreground">
      Switch artifact
      <select
        className="app-focus h-9 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground"
        value={artifact.href}
        onChange={event => {
          const entry = groups
            .flatMap(({ kind }) => data[kind])
            .find(row => journeyArtifactViewerHref(row.href) === event.target.value)
          if (entry) view.openArtifact({ href: journeyArtifactViewerHref(entry.href), title: entry.title }, null)
        }}
      >
        {groups
          .filter(({ kind }) => data[kind].length)
          .map(({ kind, label }) => (
            <optgroup key={kind} label={label}>
              {data[kind].map(entry => (
                <option key={entry.id} value={journeyArtifactViewerHref(entry.href)}>
                  {entry.title}
                </option>
              ))}
            </optgroup>
          ))}
      </select>
    </label>
  )
}

function ArtifactFrame({ artifact }: { artifact: OpenArtifact }) {
  return (
    <iframe
      key={artifact.href}
      src={artifact.href}
      title={`${artifact.title} details`}
      className="min-h-0 w-full flex-1 border-0 bg-card"
    />
  )
}

function ArtifactGroups({ read }: { read: ArtifactRead }) {
  const headingId = useId()
  if (!read.data) {
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground" role="status">
        {read.failed ? 'Unable to load Journey artifacts. Retrying…' : 'Loading Journey artifacts…'}
      </p>
    )
  }

  const data = read.data
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 py-4 [scrollbar-width:thin]">
      {read.failed && (
        <p className="px-1 text-xs text-muted-foreground" role="status">
          Unable to refresh. Showing saved results.
        </p>
      )}
      {groups.map(({ kind, label, empty, icon: Icon }) => (
        <section key={kind} aria-labelledby={`${headingId}-${kind}`} className="space-y-1">
          <h3 className="px-1 text-xs font-medium text-muted-foreground" id={`${headingId}-${kind}`}>
            {label}
          </h3>
          {data[kind].length ? (
            <ul>
              {data[kind].map(artifact => (
                <li key={artifact.id}>
                  <ArtifactRow artifact={artifact} icon={Icon} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-1 text-xs text-muted-foreground">{empty}</p>
          )}
        </section>
      ))}
    </div>
  )
}

const rowClass =
  'app-focus flex min-h-11 items-start gap-2 rounded-lg px-1.5 py-2 text-left text-sm hover:bg-accent/70 xl:min-h-0'
const artifactDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function ArtifactLink({
  href,
  title,
  className,
  children,
}: {
  href: string
  title: string
  className: string
  children: ReactNode
}) {
  const artifacts = use(ArtifactsContext)
  const trigger = useRef<HTMLAnchorElement>(null)
  const viewerHref = journeyArtifactViewerHref(href)
  return (
    <Link
      className={className}
      href={href}
      prefetch={false}
      ref={trigger}
      onNavigate={event => {
        if (!artifacts || viewerHref === href) return
        event.preventDefault()
        artifacts.openArtifact({ href: viewerHref, title }, trigger.current)
      }}
    >
      {children}
    </Link>
  )
}

function ArtifactRow({
  artifact,
  icon: Icon,
}: {
  artifact: JourneyComposerArtifact
  icon: (typeof groups)[number]['icon']
}) {
  const { title, label, status, createdAt, href } = artifact
  const formattedDate = createdAt ? artifactDate.format(new Date(createdAt)) : undefined
  const metadata = [label, status?.replaceAll('_', ' ').toLowerCase(), formattedDate].filter(Boolean).join(' · ')
  return (
    <ArtifactLink className={rowClass} href={href} title={title}>
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="wrap-break-word min-w-0 flex-1">
        <span className="block leading-snug">{title}</span>
        {metadata && (
          <span className="mt-0.5 block text-xs text-muted-foreground first-letter:uppercase">{metadata}</span>
        )}
      </span>
      <PanelRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </ArtifactLink>
  )
}
