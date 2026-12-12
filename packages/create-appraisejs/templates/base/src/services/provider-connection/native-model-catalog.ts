import type { ManagedWorkerModelOption } from '@/lib/quality-journey/managed-worker-preferences'

type Models = ManagedWorkerModelOption[] | undefined

/** One current account per provider. Invalidated lookups cannot repopulate a newer session. */
export function createNativeModelCatalog() {
  let current: { key: string; expiresAt: number; promise: Promise<Models> } | undefined
  return {
    clear() {
      current = undefined
    },
    read(account: string, digest: string | undefined, discover: () => Promise<Models>) {
      const key = JSON.stringify([account, digest])
      if (current?.key === key && Date.now() < current.expiresAt) return current.promise
      const promise = discover()
        .then(models => {
          if (current?.promise !== promise) return undefined
          current.expiresAt = models?.length ? Date.now() + 5 * 60_000 : 0
          return models
        })
        .catch((error: unknown) => {
          if (current?.promise === promise) current = undefined
          throw error
        })
      current = { key, promise, expiresAt: Infinity }
      return promise
    },
  }
}
