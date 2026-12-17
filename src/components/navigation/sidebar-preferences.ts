'use client'

import {
  managedWorkerProviderSchema,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import { useSyncExternalStore } from 'react'

export const navigationSidebarWidth = { min: 264, max: 360 }
export const artifactSidebarWidth = { min: 320, max: 672 }

export type SidebarArchiveEntry = {
  projectId: string
  kind: 'chat' | 'journey'
  id: string
  title: string
  provider?: ManagedWorkerProvider
}

function isArchiveEntry(value: unknown): value is SidebarArchiveEntry {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<SidebarArchiveEntry>
  return (
    (item.kind === 'chat' || item.kind === 'journey') &&
    typeof item.projectId === 'string' &&
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    (item.provider === undefined || managedWorkerProviderSchema.safeParse(item.provider).success) &&
    typeof item.title === 'string'
  )
}

type SidebarPreferences = {
  archive: SidebarArchiveEntry[]
  navigationWidth: number
  navigationCollapsed: boolean
  viewerWidth: number | null
}

const storageKey = 'appraise:sidebar-preferences:v1'
const defaults: SidebarPreferences = {
  archive: [],
  navigationWidth: navigationSidebarWidth.min,
  navigationCollapsed: false,
  viewerWidth: null,
}

const listeners = new Set<() => void>()
let storedValue: string | null | undefined
let preferences = defaults

function readWidth(value: unknown, { min, max }: { min: number; max: number }) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null
}

function parsePreferences(value: string | null): SidebarPreferences {
  if (!value) return defaults
  try {
    const saved: Partial<SidebarPreferences> | null = JSON.parse(value)
    return {
      archive: Array.isArray(saved?.archive) ? saved.archive.filter(isArchiveEntry) : [],
      navigationWidth: readWidth(saved?.navigationWidth, navigationSidebarWidth) ?? defaults.navigationWidth,
      navigationCollapsed: saved?.navigationCollapsed === true,
      viewerWidth: readWidth(saved?.viewerWidth, artifactSidebarWidth),
    }
  } catch {
    return defaults
  }
}

function getSnapshot() {
  try {
    const value = window.localStorage.getItem(storageKey)
    if (value !== storedValue) {
      storedValue = value
      preferences = parsePreferences(value)
    }
  } catch {
    // The in-memory preferences still apply when browser storage is unavailable.
  }
  return preferences
}

function subscribe(listener: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === storageKey || event.key === null) listener()
  }

  listeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useSidebarPreferences() {
  return useSyncExternalStore(subscribe, getSnapshot, () => defaults)
}

export function saveSidebarPreferences(update: Partial<SidebarPreferences>) {
  const next = { ...getSnapshot(), ...update }
  try {
    const value = JSON.stringify(next)
    window.localStorage.setItem(storageKey, value)
    storedValue = value
  } catch {
    // Resizing and collapsing remain usable for this session.
  }
  preferences = next
  for (const listener of listeners) listener()
}

export function archiveKey(item: Pick<SidebarArchiveEntry, 'projectId' | 'kind' | 'id'>) {
  return JSON.stringify([item.projectId, item.kind, item.id])
}

export function setSidebarArchived(entry: SidebarArchiveEntry, archived: boolean) {
  const key = archiveKey(entry)
  const others = getSnapshot().archive.filter(item => archiveKey(item) !== key)
  saveSidebarPreferences({ archive: archived ? [entry, ...others] : others })
}
