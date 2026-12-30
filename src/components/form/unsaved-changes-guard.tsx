'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { holdNavigation } from '@/lib/unsaved-changes'

type BrowserNavigation = EventTarget & { traverseTo: (key: string) => unknown }
type TraverseEvent = Event & { navigationType: string; destination: { key: string } }

/** The link a plain click would open in this tab, if it leads to another page of this app. */
function linkTarget(event: MouseEvent) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (!link?.href || (link.target && link.target !== '_self') || link.hasAttribute('download')) return null
  const url = new URL(link.href)
  if (url.origin !== window.location.origin) return null
  const target = url.pathname + url.search
  return target === window.location.pathname + window.location.search ? null : target + url.hash
}

/** Whether the values an editor would save differ from the ones it opened with. */
export function useHasChanged(values: unknown) {
  const current = JSON.stringify(values)
  const [opened] = useState(current)
  return current !== opened
}

/** Asks before a person leaves a page whose changes aren't saved. */
export function UnsavedChangesGuard({ unsaved, subject = 'scenario' }: { unsaved: boolean; subject?: string }) {
  const { push } = useRouter()
  const [leave, setLeave] = useState<(() => void) | null>(null)
  const leaving = useRef(false)

  useEffect(() => {
    if (!unsaved) return
    leaving.current = false
    const ask = (go: () => void) => setLeave(() => go)
    const release = holdNavigation(ask)
    const onClick = (event: MouseEvent) => {
      const target = linkTarget(event)
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      ask(() => push(target))
    }
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    // Browsers without the Navigation API can't hold the Back button, so there it leaves as before.
    const navigation = (window as Window & { navigation?: BrowserNavigation }).navigation
    const onNavigate = (event: Event) => {
      const { navigationType, destination, cancelable } = event as TraverseEvent
      if (leaving.current || navigationType !== 'traverse' || !cancelable) return
      event.preventDefault()
      ask(() => navigation?.traverseTo(destination.key))
    }
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    navigation?.addEventListener('navigate', onNavigate)
    return () => {
      release()
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onUnload)
      navigation?.removeEventListener('navigate', onNavigate)
    }
  }, [push, unsaved])

  return (
    <Dialog
      open={Boolean(leave)}
      onOpenChange={open => {
        if (!open) setLeave(null)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Leave without saving?</DialogTitle>
          <DialogDescription>
            Your changes to this {subject} aren’t saved. If you leave now, they’re lost.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              leaving.current = true
              setLeave(null)
              leave?.()
            }}
          >
            Leave without saving
          </Button>
          <Button type="button" variant="secondary" onClick={() => setLeave(null)}>
            Keep editing
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
