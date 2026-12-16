import { setTimeout as delay } from 'node:timers/promises'
import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { anonymousBrowserScope, browserFields } from '../environment/journey-browser-scope'
import { capturedControlFacts } from './quality-journey-discovery-control-presence'
import { inspectAnalysisPage } from './journey-observer'
import { observerScopeSchema } from './journey-observer-contract'
import { startJourneyObserver } from './journey-observer-runtime'
import { readInternalScoutEvidence } from './quality-journey-discovery-browser-service'

type Scope = {
  journeyId: string
  targetProjectId: string
  review?: { expectedStateHash: string; expectedReviewHash: string }
}
const frozen = z.object({
  environmentIds: z.tuple([z.string()]),
  environmentBindings: z.array(
    z.object({ environmentId: z.string(), targetOrigin: z.string(), scopeVersion: z.number() }),
  ),
})
const accepted = z.object({ evidenceReceipts: z.array(z.object({ artifactId: z.string(), contentHash: z.string() })) })

// Neither the client nor the model can supply a URL. Only revisit pages actually
// captured anonymously and accepted into this cycle's completed inspection.
async function scenarioPageScope(client: PrismaClient, input: Scope) {
  const { journeyId, targetProjectId, review } = input
  const journey = await client.qualityJourney.findFirst({
    where: {
      id: journeyId,
      targetProjectId,
      hostingMode: 'APP_SERVER_LOCAL_V1',
      status: 'ACTIVE',
      designer: null,
      ...(review
        ? {
            stage: 'SCENARIO_REVIEW',
            stateHash: review.expectedStateHash,
            activeScenarioPortfolioRevision: { reviewHash: review.expectedReviewHash },
          }
        : { stage: 'SCENARIO_DESIGN' }),
    },
    select: { activeDiscoveryRevision: true, activeCycleId: true, stateHash: true },
  })
  const revision = journey?.activeDiscoveryRevision
  if (
    !journey ||
    !revision ||
    revision.status !== 'COMPLETED' ||
    revision.cycleId !== journey.activeCycleId ||
    revision.journeyId !== journeyId ||
    revision.targetProjectId !== targetProjectId ||
    !revision.targetObservationJson
  )
    return
  const scope = frozen.safeParse(JSON.parse(revision.scoutScopeJson)).data
  const bundle = accepted.safeParse(JSON.parse(revision.targetObservationJson)).data
  if (!scope || !bundle) return
  const [environmentId] = scope.environmentIds
  const binding = scope.environmentBindings.find(row => row.environmentId === environmentId)
  const env = await client.environment.findFirst({
    where: { id: environmentId, targetProjectId, archivedAt: null },
    select: browserFields,
  })
  const grant = env && anonymousBrowserScope(env)
  if (
    !grant ||
    !binding ||
    binding.scopeVersion !== grant.scopeVersion ||
    binding.targetOrigin !== new URL(grant.baseUrl).origin
  )
    return
  const receipts = await readInternalScoutEvidence(revision, client, true)
  const admitted = receipts.filter(
    row =>
      row.environmentId === environmentId &&
      bundle.evidenceReceipts.some(ref => ref.artifactId === row.artifactId && ref.contentHash === row.contentHash),
  )
  const routes = [...new Set(admitted.map(row => row.routeId))].slice(0, 3)
  const scopeToCheck = observerScopeSchema.safeParse({
    journeyId,
    targetProjectId,
    environmentId,
    origin: binding.targetOrigin,
    routes,
    allowSearch: false,
    scopeHash: journey.stateHash,
  }).data
  if (!scopeToCheck) return
  return { scope: scopeToCheck, admitted }
}

function failureReason(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (message === 'SIGN_IN_REQUIRED') return 'ACCESS'
  if (message === 'DOCUMENT_UNAVAILABLE' || message === 'REDIRECT_BLOCKED') return 'DOCUMENT'
  if (message === 'OBSERVER_EFFECT_UNCERTAIN' || message === 'REQUEST_UNCERTAIN' || message === 'REQUEST_FAILED')
    return 'NETWORK'
  if (message.startsWith('UNAPPROVED_') || message.startsWith('UNEXPECTED_')) return 'BLOCKED'
  return 'BROWSER'
}

async function inspect(client: PrismaClient, input: Scope) {
  const target = await scenarioPageScope(client, input)
  if (!target) return
  const { scope, admitted } = target
  // A legacy inspection is evidence, not permission to navigate again on every worker attempt.
  // Only the explicit review action, bound to the current portfolio, requests a fresh browser.
  if (!input.review)
    return scope.routes.map(path => ({
      path,
      observed: true,
      controls: [],
      limitations: [],
      issue: null,
      capturedFacts: capturedControlFacts(admitted.find(row => row.routeId === path)!.facts),
    }))
  const pages = []
  for (const path of scope.routes) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await delay(attempt * 500)
      if (JSON.stringify(scope) !== JSON.stringify((await scenarioPageScope(client, input))?.scope)) return
      let browser: Awaited<ReturnType<typeof startJourneyObserver>> | undefined
      try {
        browser = await startJourneyObserver()
        const page = await inspectAnalysisPage(
          browser.page,
          scope,
          path,
          ['Search', 'Find', 'Go', 'Results', 'Search results', 'Submit', 'Explore', 'Browse', 'Next', 'Continue'],
          'design',
        )

        if (attempt < 2 && (!page || page.partial)) continue
        pages.push({
          path,
          observed: Boolean(page),
          controls: page?.controls ?? [],
          limitations: page?.issues ?? [],
          issue: !page ? 'UNSTABLE' : page.partial ? 'PARTIAL' : null,
        })
      } catch (error) {
        const issue = failureReason(error)
        if (
          attempt < 2 &&
          (issue === 'BROWSER' ||
            (error instanceof Error && ['DOCUMENT_UNAVAILABLE', 'REQUEST_FAILED'].includes(error.message)))
        )
          continue
        pages.push({ path, observed: false, controls: [], limitations: [], issue })
      } finally {
        await browser?.close()
      }
      break
    }
  }
  if (JSON.stringify(scope) === JSON.stringify((await scenarioPageScope(client, input))?.scope)) return pages
}

const checks = new Map<string, ReturnType<typeof inspect>>()
export function checkScenarioPages(client: PrismaClient, { journeyId, targetProjectId, review }: Scope) {
  const input = { journeyId, targetProjectId, review }
  const key = JSON.stringify(input)
  const existing = checks.get(key)
  if (existing) return existing
  const check = inspect(client, input)
    .catch(() => [{ path: '', observed: false, controls: [], limitations: [], issue: 'BROWSER' }])
    .finally(() => checks.delete(key))
  checks.set(key, check)
  return check
}
