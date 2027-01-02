'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { selectTargetProjectAction } from '@/actions/target-project/target-project-actions'
import { toast } from '@/hooks/use-toast'
import { currentNavigationArea } from '@/lib/navigation-area'
import { isProjectScopedPath, withProjectScope } from '@/lib/project-scope'

const recentKey = 'appraise.recent-projects'
const changed = 'appraise:project-location'

export function recentProjectIds(): string[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(recentKey) ?? '[]')
    return Array.isArray(value) ? value.filter(id => typeof id === 'string') : []
  } catch {
    return []
  }
}

function locationKey(id: string, area: string) {
  return 'appraise.location.' + id + '.' + area
}

function resumable(path: string) {
  return (
    /^\/[\w/-]+$/.test(path) &&
    isProjectScopedPath(path) &&
    ['chats', 'workspace', 'actions'].includes(currentNavigationArea(path)) &&
    path !== '/'
  )
}

// Only mounted navigation counts as a visit. Prefetching a link must never switch the project.
export function useProjectResume(projectId: string | undefined, cookieProjectId: string | undefined, pathname: string) {
  useEffect(() => {
    if (!projectId) return
    if (projectId !== cookieProjectId) {
      void selectTargetProjectAction({ targetProjectId: projectId })
        .then(result => {
          if (!result.success)
            toast({ title: 'Could not remember project', description: result.message, variant: 'destructive' })
        })
        .catch(() => toast({ title: 'Could not remember project', variant: 'destructive' }))
    }
    try {
      window.localStorage.setItem(
        recentKey,
        JSON.stringify([projectId, ...recentProjectIds().filter(id => id !== projectId)].slice(0, 4)),
      )
    } catch {
      // Storage may be unavailable. The server cookie still remembers the selection.
    }
  }, [projectId, cookieProjectId])

  useEffect(() => {
    if (!projectId || !resumable(pathname)) return
    try {
      window.sessionStorage.setItem(locationKey(projectId, currentNavigationArea(pathname)), pathname)
      window.dispatchEvent(new Event(changed))
    } catch {
      // Fall back to the section's default page.
    }
  }, [projectId, pathname])
}

export function resumePath(projectId: string, fallback: string) {
  if (!resumable(fallback)) return fallback
  const area = currentNavigationArea(fallback)
  try {
    const path = window.sessionStorage.getItem(locationKey(projectId, area))
    if (path && resumable(path) && currentNavigationArea(path) === area) return path
  } catch {
    // Private browsing may disable storage.
  }
  return fallback
}

function subscribe(callback: () => void) {
  window.addEventListener(changed, callback)
  return () => window.removeEventListener(changed, callback)
}

export function useSectionHref(projectId: string | undefined, fallback: string) {
  const path = useSyncExternalStore(
    subscribe,
    () => (projectId ? resumePath(projectId, fallback) : fallback),
    () => fallback,
  )
  return projectId ? withProjectScope(path, projectId) : path
}
