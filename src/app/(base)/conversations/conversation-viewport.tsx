'use client'

import { ArrowDown } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'

function nearBottom(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 24
}

function openThreadPosition(scroller: HTMLElement, followLatest: boolean) {
  const target = document.getElementById(window.location.hash.slice(1))
  if (target && scroller.contains(target)) {
    target.scrollIntoView?.({ block: 'start' })
    return false
  }
  if (followLatest) scroller.scrollTop = scroller.scrollHeight
  return followLatest
}

export function ConversationViewport({
  header,
  children,
  composer,
  label,
  followLatest = true,
}: {
  header: ReactNode
  children: ReactNode
  composer: ReactNode
  label: string
  followLatest?: boolean
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(followLatest)
  const [showLatest, setShowLatest] = useState(false)

  useEffect(() => {
    const scroller = viewport.current
    const thread = content.current
    if (!scroller || !thread) return

    following.current = openThreadPosition(scroller, followLatest)
    if (typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      if (following.current) scroller.scrollTop = scroller.scrollHeight
      setShowLatest(!nearBottom(scroller))
    })
    observer.observe(thread)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [followLatest])

  return (
    <div className="-mx-4 -mb-6 flex h-[calc(100dvh-4rem)] min-w-0 flex-col sm:-mx-6 lg:-my-5 lg:h-dvh">
      <div className="shrink-0 px-4 pt-4 sm:px-6 lg:px-10">{header}</div>
      <div className="relative min-h-0 flex-1">
        <div
          aria-label={label}
          className="app-focus h-full overflow-y-auto overscroll-contain px-4 [scrollbar-color:rgb(var(--input-rgb)/0.38)_transparent] [scrollbar-width:thin] focus-visible:outline-offset-[-2px] sm:px-6 lg:px-10"
          onScroll={event => {
            following.current = nearBottom(event.currentTarget)
            setShowLatest(!following.current)
          }}
          ref={viewport}
          role="region"
          tabIndex={0}
        >
          <div className="mx-auto w-full max-w-[50rem] space-y-5 pb-10 pt-6" ref={content}>
            {children}
          </div>
        </div>
        <Button
          aria-hidden={!showLatest}
          aria-label="Jump to latest"
          className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-card shadow-md transition-[opacity,transform] duration-150 data-[visible=false]:pointer-events-none data-[visible=false]:translate-y-2 data-[visible=false]:opacity-0"
          data-visible={showLatest}
          onClick={() => {
            const scroller = viewport.current
            const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
            scroller?.scrollTo({ top: scroller.scrollHeight, behavior: reducedMotion ? 'instant' : 'smooth' })
            scroller?.focus({ preventScroll: true })
          }}
          size="icon"
          tabIndex={showLatest ? 0 : -1}
          title="Jump to latest"
          type="button"
          variant="outline"
        >
          <ArrowDown aria-hidden="true" />
        </Button>
      </div>
      {composer != null && (
        <div className="shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-6 lg:px-10">
          <div className="mx-auto w-full max-w-[50rem]">{composer}</div>
        </div>
      )}
    </div>
  )
}
