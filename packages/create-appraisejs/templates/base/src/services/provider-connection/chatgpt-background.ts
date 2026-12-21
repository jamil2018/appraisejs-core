import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

export type ChatGptBackgroundChoices = { titles: boolean; journeys: boolean }
type Scope = { targetProjectId: string; journeyId: string }
type Grant = { grantId: string; account: string; controller: AbortController }
type JourneyGrant = Grant & { scopes: Set<string> }
const key = (scope: Scope) => JSON.stringify([scope.targetProjectId, scope.journeyId])

// Only the running local server can issue and hold these permissions. Neither
// a saved provider registration nor a queued work item carries authorization.
export function createChatGptBackground() {
  let titles: Grant | undefined
  let journeys: JourneyGrant | undefined
  let revision: string = randomUUID()

  function renew<T extends Grant>(current: T | undefined, enabled: boolean, grantId: string, issue: () => T) {
    if (enabled && current?.grantId === grantId) return current
    current?.controller.abort()
    return enabled ? issue() : undefined
  }

  return {
    settings(grantId: string) {
      return { revision, titles: titles?.grantId === grantId, journeys: journeys?.grantId === grantId }
    },
    clear() {
      titles?.controller.abort()
      journeys?.controller.abort()
      titles = journeys = undefined
      revision = randomUUID()
    },
    update(grantId: string, account: string, choices: ChatGptBackgroundChoices, expectedRevision: string) {
      if (expectedRevision !== revision) return
      const issue = () => ({ grantId, account, controller: new AbortController() })
      titles = renew(titles, choices.titles, grantId, issue)
      journeys = renew(journeys, choices.journeys, grantId, () => ({ ...issue(), scopes: new Set<string>() }))
      revision = randomUUID()
    },
    titleSignal(grantId: string, account: string) {
      if (titles && titles.grantId === grantId && titles.account === account) return titles.controller.signal
    },

    // Capture at Start, enroll only after a fresh creation commits. Re-enabling
    // never resurrects a previous Journey or its pending capacity waits.
    onJourneyStart(grantId: string, account: string) {
      const grant = journeys
      if (!grant || grant.grantId !== grantId || grant.account !== account) return
      return (scope: Scope) => {
        if (journeys === grant) grant.scopes.add(key(scope))
      }
    },

    journey(scope: Scope, account: string | null) {
      const grant = journeys
      if (!grant || grant.account !== account || !grant.scopes.has(key(scope))) return
      return { grantId: grant.grantId, account: grant.account, signal: grant.controller.signal }
    },
  }
}

// Carry the original grant through asynchronous browser preparation, role
// reservation and transport. A later reauthorization cannot replace it.
export const backgroundJourney = new AsyncLocalStorage<
  Scope & {
    role: string
    grantId: string
    account: string
    signal: AbortSignal
  }
>()
