'use client'

import { ArrowDown } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'

import { ChatLiveTurn, useChatLiveTurn } from './chat-live-turn'
import { JourneyArtifactsControl, JourneyArtifactsLayout } from './journey-artifacts'

function nearBottom(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 24
}

function positionReview(scroller: HTMLElement, anchor?: string) {
  if (!anchor || window.location.hash) return false
  const review = document.getElementById(anchor)
  if (!review || !scroller.contains(review)) return false
  scroller.scrollTop += review.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24
  return true
}

function openThreadPosition(scroller: HTMLElement, followLatest: boolean, reviewAnchor?: string) {
  const anchor = window.location.hash.slice(1)
  // Keep the transcript from following new content while the cited checks load.
  const target =
    document.getElementById(anchor) ??
    (/^investigation-check-\d+$/.test(anchor) ? document.getElementById('investigation') : null)
  if (target && scroller.contains(target)) {
    target.scrollIntoView?.({ block: 'start' })
    return false
  }
  // A browser can focus or scroll to a transcript control before React hydrates.
  // Moving the thread between pointerdown and pointerup drops the original click.
  if ((scroller.scrollTop > 0 && !nearBottom(scroller)) || scroller.querySelector(':active, :focus')) return false
  if (positionReview(scroller, reviewAnchor)) return false
  if (followLatest) scroller.scrollTop = scroller.scrollHeight
  return followLatest
}

export function ConversationViewport({
  header,
  children,
  composer,
  label,
  followLatest = true,
  followRevision,
  reviewAnchor,
  journeyArtifacts,
  savedPromptIds,
  emptyContent,
  embedded = false,
}: {
  header: ReactNode
  children?: ReactNode
  composer: ReactNode
  label: string
  followLatest?: boolean
  followRevision?: string
  reviewAnchor?: string
  savedPromptIds?: string[]
  emptyContent?: ReactNode
  /** Fills the space its parent gives it, instead of the whole page. */
  embedded?: boolean
  journeyArtifacts?: { journeyId: string; projectId: string }
}) {
  const live = useChatLiveTurn()
  const empty = emptyContent != null && !live?.turn
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(followLatest)
  const lastTop = useRef(0)
  const lastRevision = useRef(followRevision)
  const actedOnStage = useRef(false)
  const [showLatest, setShowLatest] = useState(false)

  useEffect(() => {
    const scroller = viewport.current
    const thread = content.current
    if (!scroller || !thread) return

    following.current = openThreadPosition(scroller, followLatest, reviewAnchor)
    if (typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      // Moving the thread under a pressed control would drop its click. Catch up on release.
      if (following.current && !scroller.querySelector(':active')) scroller.scrollTop = scroller.scrollHeight
      setShowLatest(!nearBottom(scroller))
    })
    observer.observe(thread)
    observer.observe(scroller)
    const catchUp = () => {
      // Runs after the click that this release completes, which may open a panel and stop following.
      window.setTimeout(() => {
        if (following.current) scroller.scrollTop = scroller.scrollHeight
      })
    }
    scroller.addEventListener('pointerup', catchUp)
    return () => {
      observer.disconnect()
      scroller.removeEventListener('pointerup', catchUp)
    }
  }, [empty, followLatest, reviewAnchor, journeyArtifacts?.journeyId, journeyArtifacts?.projectId])

  useEffect(() => {
    if (lastRevision.current === followRevision) return
    const stageChanged = lastRevision.current?.split(':')[0] !== followRevision?.split(':')[0]
    lastRevision.current = followRevision
    if (stageChanged) {
      // The person's decision moved the Journey on. Show them what happens next.
      if (actedOnStage.current && !reviewAnchor) following.current = true
      actedOnStage.current = false
    }
    if (!followLatest || window.location.hash || !following.current) return
    const scroller = viewport.current
    if (!scroller) return
    scroller.scrollTop = scroller.scrollHeight
  }, [followRevision, followLatest, reviewAnchor])

  // Your own new message is always worth showing, even after reading back.
  const startedAt = live?.turn?.startedAt
  const latestMessage = live?.turn || journeyArtifacts || !followLatest ? undefined : savedPromptIds?.at(-1)
  const shownMessage = useRef(latestMessage)
  useEffect(() => {
    const saved = latestMessage !== undefined && latestMessage !== shownMessage.current
    if (latestMessage !== undefined) shownMessage.current = latestMessage
    const scroller = viewport.current
    if ((!startedAt && !saved) || !scroller) return
    following.current = true
    scroller.scrollTop = scroller.scrollHeight
  }, [startedAt, latestMessage])

  // A Journey shows its review cards below the saved discussion. Bring the new answer into view, not the cards.
  const promptId = live?.turn?.savedPromptId
  const answered = Boolean(journeyArtifacts && promptId && savedPromptIds?.includes(promptId))
  useLayoutEffect(() => {
    const scroller = viewport.current
    const question = [...(content.current?.querySelectorAll('li[data-role="USER"]') ?? [])].at(-1)
    if (!answered || !scroller || !question) return
    const offset = question.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12
    if (offset >= 0) return
    following.current = false
    scroller.scrollTop += offset
  }, [answered, promptId])

  // Reading a review means moving between its scenarios, criteria and views. That changes the height of the
  // thread, so following its end would carry the reader away from the control they just used.
  function keepReadingPosition(target: EventTarget, usedArrowKey = false) {
    const button = target instanceof Element ? target.closest('#current-work button') : null
    if (!button) return
    const switchesView = button.matches('[aria-pressed], [aria-expanded]')
    if (reviewAnchor || switchesView) following.current = false
    else if (!usedArrowKey) following.current = true
    if (!switchesView && !usedArrowKey) actedOnStage.current = true
  }

  const conversation = (
    <div
      className="@container group/chat flex min-w-0 flex-1 flex-col overflow-y-auto"
      data-conversation-column=""
      data-chat-empty={empty}
    >
      <div className="mx-auto w-full max-w-[53rem] shrink-0 px-4 pt-4 sm:px-6">
        {header}
        {journeyArtifacts && (
          <div className="pb-2 xl:hidden">
            <JourneyArtifactsControl />
          </div>
        )}
      </div>
      <div className="relative min-h-48 flex-1" hidden={empty}>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background to-transparent"
        />
        <div
          aria-label={label}
          className="app-focus absolute inset-0 overflow-y-auto px-4 [scrollbar-color:rgb(var(--input-rgb)/0.38)_transparent] [scrollbar-width:thin] focus-visible:outline-offset-[-2px] sm:px-6"
          onClickCapture={event => {
            keepReadingPosition(event.target)
            const summary = event.target instanceof Element ? event.target.closest('summary') : null
            const details = summary?.parentElement
            if (!(details instanceof HTMLDetailsElement) || details.open) return
            // Keyboard activation has no pointerdown. Keep the top of a tall review in view
            // instead of letting the transcript observer follow its newly expanded bottom.
            following.current = false
            const scroller = event.currentTarget
            requestAnimationFrame(() => {
              if (!details.open || !scroller.contains(details)) return
              const bounds = scroller.getBoundingClientRect()
              const panel = details.getBoundingClientRect()
              const offset = Math.min(panel.bottom - bounds.bottom + 16, panel.top - bounds.top - 12)
              if (offset > 0) scroller.scrollTop += offset
            })
          }}
          onKeyDownCapture={event => {
            if (event.key.startsWith('Arrow')) keepReadingPosition(event.target, true)
          }}
          onScroll={event => {
            const { scrollTop } = event.currentTarget
            const atLatest = nearBottom(event.currentTarget)
            // A new message also leaves the thread short of its end. Only moving up means reading back.
            // Content that got shorter also moves the thread up to its end. That isn't a wish to follow it.
            if (atLatest) following.current ||= scrollTop >= lastTop.current
            else if (scrollTop < lastTop.current) following.current = false
            lastTop.current = scrollTop
            setShowLatest(!atLatest)
          }}
          ref={viewport}
          role="region"
          tabIndex={0}
        >
          <div className="mx-auto w-full max-w-[50rem] space-y-5 pb-10 pt-6" ref={content}>
            {children}
            <ChatLiveTurn savedPromptIds={savedPromptIds} />
          </div>
        </div>
        <Button
          aria-hidden={!showLatest}
          aria-label="Jump to latest"
          className="absolute bottom-3 right-4 z-10 rounded-full bg-card shadow-md transition-[opacity,transform] duration-150 data-[visible=false]:pointer-events-none data-[visible=false]:translate-y-2 data-[visible=false]:opacity-0"
          data-visible={showLatest}
          onClick={() => {
            const scroller = viewport.current
            following.current = true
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
      <ConversationFooter {...{ empty, embedded, emptyContent, composer }} />
    </div>
  )

  return (
    <div
      className={
        embedded
          ? 'flex min-h-0 min-w-0 flex-1'
          : '-mx-4 -mb-6 flex h-[calc(100dvh-4rem)] min-w-0 sm:-mx-6 lg:-my-5 lg:h-dvh'
      }
    >
      {journeyArtifacts ? (
        <JourneyArtifactsLayout
          key={JSON.stringify([journeyArtifacts.projectId, journeyArtifacts.journeyId])}
          scope={journeyArtifacts}
        >
          {conversation}
        </JourneyArtifactsLayout>
      ) : (
        conversation
      )}
    </div>
  )
}

function ConversationFooter({
  empty,
  embedded,
  emptyContent,
  composer,
}: {
  empty: boolean
  embedded: boolean
  emptyContent: ReactNode
  composer: ReactNode
}) {
  return (
    <>
      {empty && (
        <div
          className={
            embedded
              ? 'mx-auto mt-auto w-full max-w-[50rem] shrink-0 pb-4 sm:px-6'
              : 'mx-auto flex w-full max-w-[50rem] flex-1 flex-col justify-end px-4 pb-4 sm:px-6'
          }
        >
          {emptyContent}
        </div>
      )}
      {composer != null && (
        <div
          className={
            empty
              ? embedded
                ? 'mx-auto mb-auto w-full max-w-[50rem] shrink-0 pb-4 pt-2 sm:px-6'
                : 'mx-auto w-full max-w-[50rem] flex-1 px-4 pt-2 sm:px-6'
              : 'shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-6'
          }
        >
          <div className="mx-auto w-full min-w-0 max-w-[50rem]">{composer}</div>
        </div>
      )}
    </>
  )
}
