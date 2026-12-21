import { grokJourneyMatches, grokReconnect } from './grok-journey-binding'
import prisma from '@/config/db-config'
import type { JourneyProviderChoices, JourneyProviderChoiceScope } from '@/lib/quality-journey/journey-provider-choices'
import {
  managedWorkerProviders,
  type ManagedWorkerModelOption,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'

import { readChatGptJourneyConnection } from './chatgpt-journey-sender'
import { fetchManagedJourneyModelOptions } from './app-managed-journey-models'
import {
  getManagedJourneyProviderObservation,
  presentManagedJourneyProviderReadiness,
  type ManagedJourneyProviderObservation,
} from './app-managed-journey-readiness'

const connectionLifetimeMs = 2 * 60_000
const catalogLifetimeMs = 5 * 60_000
const retryAfterMs = 30_000

type Entry = {
  observation?: ManagedJourneyProviderObservation
  observedAt?: number
  models?: ManagedWorkerModelOption[]
  checkAfter: number
  modelsAfter: number
  pending?: Promise<void>
}

export function createManagedJourneyProviderCache({
  probe,
  fetchModels,
  now = Date.now,
}: {
  probe: typeof getManagedJourneyProviderObservation
  fetchModels: typeof fetchManagedJourneyModelOptions
  now?: () => number
}) {
  const entries = new Map<ManagedWorkerProvider, Entry>()

  function refresh(provider: ManagedWorkerProvider, entry: Entry, lookAhead = 0) {
    if (entry.pending) return
    const started = now()
    const checkConnection = entry.checkAfter <= started + lookAhead
    if (!checkConnection && !(entry.observation?.ready && entry.modelsAfter <= now())) return

    entry.pending = Promise.resolve()
      .then(async () => {
        if (checkConnection) {
          const observation = await probe(provider)
          if (entries.get(provider) !== entry) return
          entry.observation = observation
          entry.observedAt = now()
          entry.checkAfter =
            observation.state === 'check_connection' ? now() + retryAfterMs : started + connectionLifetimeMs
          if (!observation.ready) {
            entry.models = undefined
            entry.modelsAfter = 0
          }
        }
        if (!entry.observation?.ready || entry.modelsAfter > now()) return
        const models = await fetchModels(provider)
        if (entries.get(provider) !== entry) return
        if (models !== undefined) entry.models = models
        entry.modelsAfter = now() + (models === undefined ? retryAfterMs : catalogLifetimeMs)
      })
      .catch(() => {
        if (entry.checkAfter <= now()) entry.checkAfter = now() + retryAfterMs
        if (entry.modelsAfter <= now()) entry.modelsAfter = now() + retryAfterMs
      })
      .finally(() => {
        entry.pending = undefined
      })
  }

  function ensure(provider: ManagedWorkerProvider, lookAhead = 0) {
    let entry = entries.get(provider)
    if (!entry) {
      entry = { checkAfter: 0, modelsAfter: 0 }
      entries.set(provider, entry)
    }
    refresh(provider, entry, lookAhead)
    return entry
  }

  function read(scope: JourneyProviderChoiceScope): JourneyProviderChoices {
    const choices: JourneyProviderChoices = { readiness: {}, availableModels: {}, refreshing: false }
    for (const provider of managedWorkerProviders) {
      const entry = ensure(provider)
      if (entry.observation) {
        const { ready, state, reason, actionLabel } = entry.observation
        choices.readiness[provider] = presentManagedJourneyProviderReadiness(scope, provider, {
          ready,
          state,
          reason,
          actionLabel,
        })
      }
      if (entry.models !== undefined) choices.availableModels[provider] = entry.models
      if (entry.pending) choices.refreshing = true
    }
    return choices
  }

  function observe(provider: ManagedWorkerProvider, observation: ManagedJourneyProviderObservation) {
    const current = entries.get(provider)
    const checkAfter = now() + (observation.ready ? connectionLifetimeMs : retryAfterMs)
    if (observation.ready && current?.observation?.ready) {
      current.observation = observation
      current.checkAfter = checkAfter
      refresh(provider, current)
      return
    }
    const entry: Entry = { observation, observedAt: now(), checkAfter, modelsAfter: 0 }
    entries.set(provider, entry)
    refresh(provider, entry)
  }

  return {
    read,
    // Only the initial Connect button may reuse a recent signed-out check.
    // Never infer access, completion or an account from this snapshot.
    recentDisconnected(provider: 'CLAUDE_CODE' | 'CURSOR') {
      const entry = entries.get(provider)
      if (entry?.observedAt === undefined || now() - entry.observedAt >= retryAfterMs) return
      const status = entry.observation?.connectionStatus
      return status?.state === 'disconnected' ? status : undefined
    },
    warm() {
      for (const provider of managedWorkerProviders) ensure(provider)
    },
    // Reuse startup discovery and its in-flight checks. Never wait for a
    // different provider before preparing the Claude image.
    async warmChat() {
      ensure('CHATGPT', 60_000)
      ensure('CURSOR', 60_000)
      const claude = ensure('CLAUDE_CODE')
      await claude.pending
      return entries.get('CLAUDE_CODE') === claude && claude.observation?.ready === true
    },
    invalidate(provider: ManagedWorkerProvider) {
      entries.delete(provider)
    },
    observe,
  }
}

const processCache = globalThis as typeof globalThis & {
  appraiseManagedJourneyProviderCache?: ReturnType<typeof createManagedJourneyProviderCache>
  appraiseManagedChatGptAccount?: string
  appraiseManagedJourneyProviderTimer?: ReturnType<typeof setInterval>
}
const cache = (processCache.appraiseManagedJourneyProviderCache ??= createManagedJourneyProviderCache({
  probe: getManagedJourneyProviderObservation,
  fetchModels: fetchManagedJourneyModelOptions,
}))

export const readManagedJourneyProviderChoices = cache.read
export const recentDisconnectedProvider = cache.recentDisconnected

/** Report the bound account on a saved Journey without exposing its key to the client. */
export async function readCurrentManagedJourneyProviderChoices(scope: JourneyProviderChoiceScope) {
  const current = await readChatGptJourneyConnection()
  if (processCache.appraiseManagedChatGptAccount !== current?.key) {
    processCache.appraiseManagedChatGptAccount = current?.key
    cache.invalidate('CHATGPT')
  }
  const choices = cache.read(scope)
  const journeyId = /^\/quality-journeys\/([^/?#]+)(?:[?#]|$)/.exec(scope.returnTo ?? '')?.[1]
  if (!journeyId || journeyId === 'new') return choices
  const journey = await prisma.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId: scope.targetProjectId, managedWorkerProvider: 'CHATGPT' },
    select: { managedChatGptAccountKey: true },
  })
  if (journey && (!journey.managedChatGptAccountKey || journey.managedChatGptAccountKey !== current?.key)) {
    choices.availableModels.CHATGPT = []
    choices.readiness.CHATGPT = presentManagedJourneyProviderReadiness(scope, 'CHATGPT', {
      ready: false,
      state: 'sign_in',
      reason: 'Reconnect the ChatGPT account originally used for this Journey.',
      actionLabel: 'Manage ChatGPT connection',
    })
  }
  if (!journey && choices.readiness.CURSOR?.ready) {
    const savedGrok = await prisma.qualityJourney.findFirst({
      where: { id: journeyId, targetProjectId: scope.targetProjectId, managedWorkerProvider: 'CURSOR' },
      select: { id: true },
    })
    if (savedGrok && !(await grokJourneyMatches(prisma, { journeyId, targetProjectId: scope.targetProjectId }))) {
      choices.availableModels.CURSOR = []
      choices.readiness.CURSOR = presentManagedJourneyProviderReadiness(scope, 'CURSOR', {
        ready: false,
        state: 'check_connection',
        reason: grokReconnect,
        actionLabel: 'Manage Grok Build connection',
      })
    }
  }
  return choices
}
export function startManagedJourneyProviderRefresh() {
  if (processCache.appraiseManagedJourneyProviderTimer) return
  cache.warm()
  processCache.appraiseManagedJourneyProviderTimer = setInterval(cache.warm, retryAfterMs)
  processCache.appraiseManagedJourneyProviderTimer.unref()
}
export const invalidateManagedJourneyProviderChoices = cache.invalidate
export const observeManagedJourneyProviderChoice = cache.observe

export const refreshChatProviders = cache.warmChat
