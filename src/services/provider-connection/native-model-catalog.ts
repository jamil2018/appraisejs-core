import type { ManagedWorkerModelOption } from '@/lib/quality-journey/managed-worker-preferences'

type Models<T> = T[] | undefined

/** One current account per provider. Invalidated lookups cannot repopulate a newer session. */
export function createNativeModelCatalog<T = ManagedWorkerModelOption>() {
  let current: { key: string; expiresAt: number; promise: Promise<Models<T>>; fresh?: Promise<Models<T>> } | undefined
  return {
    prime(account: string, models: T[]) {
      const key = JSON.stringify([account, undefined])
      if (models.length && (!current || (current.key === key && current.expiresAt !== Infinity && !current.fresh)))
        current = { key, expiresAt: Date.now() + 300_000, promise: Promise.resolve(models) }
    },
    clear() {
      current = undefined
    },
    read(account: string, digest: string | undefined, discover: (background: boolean) => Promise<Models<T>>) {
      const key = JSON.stringify([account, digest])
      const now = Date.now()
      const hit = current?.key === key ? current : undefined
      if (hit && now < hit.expiresAt - 60_000) return hit.promise
      if (hit?.fresh) return now < hit.expiresAt ? hit.promise : hit.fresh
      const background = Boolean(hit && now < hit.expiresAt)
      const promise = discover(background)
        .then(models => {
          if (current?.promise !== promise && current?.fresh !== promise) return undefined
          current = models?.length
            ? { key, expiresAt: Date.now() + 300_000, promise: Promise.resolve(models) }
            : undefined
          return models
        })
        .catch((error: unknown) => {
          if (current?.promise === promise || current?.fresh === promise) current = undefined
          throw error
        })
      if (hit && background) {
        hit.fresh = promise
        void promise.catch(() => undefined)
        return hit.promise
      }
      current = { key, promise, expiresAt: Infinity }
      return promise
    },
  }
}
