import { useSyncExternalStore } from 'react'
import { z } from 'zod'

const draftSchema = z.object({
  revision: z.string(),
  viewed: z.array(z.string()),
  notes: z.record(z.string(), z.string()),
})

export type ReviewDraft = z.infer<typeof draftSchema>

const event = 'appraise-code-review-draft'

function subscribe(listener: () => void) {
  window.addEventListener(event, listener)
  return () => window.removeEventListener(event, listener)
}

function read(key: string) {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function parse(raw: string | null): ReviewDraft | null {
  if (raw === null) return null
  try {
    const parsed = draftSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function useStored(key: string) {
  return useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  )
}

function persist(key: string, latest: string, draft: ReviewDraft) {
  try {
    sessionStorage.setItem(key, JSON.stringify(draft))
    sessionStorage.setItem(latest, draft.revision)
    window.dispatchEvent(new Event(event))
  } catch {
    // The browser may restrict session storage.
  }
}

function draftAt(raw: string | null, revision: string) {
  const draft = parse(raw)
  return draft?.revision === revision ? draft : null
}

function useDraftGroup(group: string, key: string, revision: string) {
  const stored = useStored(key)
  const rawLegacy = useStored(group)
  return draftAt(stored, revision) ?? draftAt(rawLegacy, revision)
}

function useLatestRevision(group: string, latest: string) {
  const previous = useStored(latest)
  const rawLegacy = useStored(group)
  return previous ?? parse(rawLegacy)?.revision
}

export function useReviewDraft(projectId: string, view: string, revision: string) {
  const group = 'appraise:review:' + JSON.stringify([projectId, view])
  const key = group + ':' + revision
  const latest = group + ':latest'
  const saved = useDraftGroup(group, key, revision)
  const previous = useLatestRevision(group, latest)
  return {
    draft: saved ?? { revision, viewed: [], notes: {} },
    stale: previous !== undefined && previous !== revision,
    save: (next: ReviewDraft) => persist(key, latest, next),
  }
}
