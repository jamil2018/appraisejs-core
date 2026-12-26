import { retryableCheck } from './journey-design-outcomes'
import { needsInteractionPermission } from './journey-observer-document'
import { publicReadPath } from '../../../packages/cucumber-runtime/src/verified-navigation'
import { pendingBrowserPage } from './analysis-browser-grant'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import type { PrismaClient, Prisma, QualityJourneyDiscoveryRevision } from '@prisma/client'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import {
  discoveryBrowserReceiptSchema,
  discoveryBrowserReceiptIssuer,
  discoveryBrowserReceiptKind,
  discoveryBrowserVerificationStrength,
} from '@/lib/quality-journey/discovery-browser-contracts'
import { assertCurrentCoordinatorSession } from './quality-journey-coordinator-session'
import {
  blocked,
  checkpoint,
  designContext,
  lookupCandidate,
  recordVerification,
  readVerifiedDesign,
  validateRecheckGrant,
  planSchema,
  assertDesignRecheck,
  type DesignPlan,
  type RunScope,
} from './journey-design-knowledge'
import { logManagedJourney } from './app-managed-journey-log'
import type { ObserverCheck } from './journey-observer-contract'
import { observeJourney, unresolvedCheck, type ObserverEvent } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'

type Reservation = Awaited<ReturnType<typeof designContext>> & {
  run: RunScope
  environmentId: string
  plan: DesignPlan
  recoveryIds?: string[]
  effectGrant?: { probeId: string; digest: string }
  retry?: {
    validate: (
      tx: Db,
      journey: import('@prisma/client').QualityJourney,
      revision: QualityJourneyDiscoveryRevision,
      run: RunScope,
    ) => Promise<{ probes: DesignPlan['probes']; context: { scopeHash: string } }>
    finish: (tx: Db, run: RunScope) => Promise<void>
  }
  attemptOffset?: number
  expectedStateHash: string
  ownerId: string
  generation: number
}
type Db = Prisma.TransactionClient

export async function pendingInteraction(
  tx: Db,
  scope: { journeyId: string; targetProjectId: string },
  journey: Parameters<typeof pendingBrowserPage>[2],
  approval: string,
  probes: DesignPlan['probes'],
) {
  for (const probe of probes) {
    if (
      (probe.kind !== 'activate' && probe.kind !== 'type') ||
      !probe.fieldName ||
      !needsInteractionPermission(probe.fieldName)
    )
      continue
    const request = await pendingBrowserPage(tx, scope, journey, probe.route, {
      label:
        probe.kind === 'activate'
          ? 'Click “' + probe.fieldName + '”'
          : 'Enter “' + probe.query + '” in “' + probe.fieldName + '”',
      binding: hash({ approval, probe }),
    })
    if (request) return request
  }
}

function invalidInspectionRevision(
  r: Reservation,
  revision: QualityJourneyDiscoveryRevision & { scoutWorkItem: { status: string; currentAttempt: number } },
) {
  return r.plan.recheck
    ? revision.status !== 'COMPLETED'
    : revision.status !== 'COLLECTING' ||
        revision.scoutWorkItem.status !== 'ELIGIBLE' ||
        revision.scoutWorkItem.currentAttempt !== 0
}

async function assertRun(tx: Db, r: Reservation, pendingOperation: string | null = null) {
  const { journeyId, targetProjectId, runId, discoveryRevisionId } = r.run
  const scope = { journeyId, targetProjectId }
  const { journey } = await assertCurrentCoordinatorSession(
    {
      ...scope,
      coordinatorSessionId: r.ownerId,
      coordinatorGeneration: r.generation,
      coordinatorPrincipalId: 'appraise-local:' + targetProjectId,
    },
    tx,
  )
  const design = await tx.journeyDesign.findFirst({
    where: { ...scope, runId, discoveryRevisionId, pendingOperation, status: 'RUNNING' },
  })
  const revision = await tx.qualityJourneyDiscoveryRevision.findUnique({
    where: { id: discoveryRevisionId },
    include: { scoutWorkItem: true },
  })
  if (
    !design ||
    !revision ||
    journey.status !== 'ACTIVE' ||
    (r.plan.recheck
      ? journey.stage !== (r.retry ? 'EXECUTION' : 'AUTOMATION') ||
        journey.activeScenarioPortfolioRevisionId !== r.plan.recheck.portfolioId
      : journey.stage !== 'DISCOVERY') ||
    journey.stateHash !== r.expectedStateHash ||
    invalidInspectionRevision(r, revision) ||
    design.scopeHash !== r.scopeHash ||
    revision.analysisApprovalContentHash !== r.plan.approval ||
    (!r.retry && (await designContext(journey, revision, r.environmentId, tx)).scopeHash !== r.scopeHash)
  )
    blocked()
  if (r.retry) {
    const checked = await r.retry.validate(tx, journey, revision, r.run)
    if (json(checked.probes) !== json(r.plan.probes) || checked.context.scopeHash !== r.scopeHash) blocked()
    return revision
  }
  if (await pendingInteraction(tx, scope, journey, r.plan.approval, r.plan.probes))
    blocked('Review this action before continuing.')
  return revision
}

// Bind one canonical Scout snapshot to the verified transitions. No provider text or page URL query is copied.
async function seal(tx: Db, r: Reservation, revision: QualityJourneyDiscoveryRevision) {
  const { journeyId, targetProjectId, discoveryRevisionId, runId } = r.run
  const design = await readVerifiedDesign({ journeyId, targetProjectId, discoveryRevisionId }, tx)
  if (!design) blocked()
  // One receipt for each page, with the facts observed there. All commit to the same design snapshot.
  for (const [index, routeId] of [...new Set(design.checks.map(c => c.probe.route))].entries())
    await sealPage(tx, r, revision, design.checks, routeId, 'design_' + runId + (index ? '_' + (index + 1) : ''))
}

async function sealPage(
  tx: Db,
  r: Reservation,
  revision: QualityJourneyDiscoveryRevision,
  checks: NonNullable<Awaited<ReturnType<typeof readVerifiedDesign>>>['checks'],
  routeId: string,
  artifactId: string,
) {
  const { journeyId, targetProjectId, discoveryRevisionId, runId } = r.run
  const observationFacts = checks.filter(c => c.probe.route === routeId).map(c => [c.subject, c.signal].join(' · '))
  const receipt = discoveryBrowserReceiptSchema.parse({
    schemaVersion: 'appraise.discovery-browser-receipt/v1',
    issuer: discoveryBrowserReceiptIssuer,
    verificationStrength: discoveryBrowserVerificationStrength,
    artifactId,
    sessionId: runId,
    sessionGeneration: 1,
    processInstanceId: processInstance,
    journeyId,
    targetProjectId,
    cycleId: revision.cycleId,
    discoveryRevisionId,
    workItemId: revision.scoutWorkItemId,
    environmentId: r.environmentId,
    environmentScopeVersion: r.context.scopeVersion,
    routeId,
    snapshotId: 'design:' + hash(checks.map(c => c.evidenceHash)).slice(7),
    accessMode: 'ANONYMOUS',
    accessOutcome: 'ACTIVE',
    capturedAt: new Date().toISOString(),
    url: r.origin + routeId,
    title: '[not persisted]',
    observationFacts,
    observationFactsHash: hash(observationFacts),
    note: 'Human-confirmed browser access records local access only; it does not identify a natural person or attest IdP identity.',
  })
  await tx.qualityJourneyArtifact.create({
    data: {
      id: artifactId,
      identityKey: artifactId,
      artifactId,
      journeyId,
      targetProjectId,
      cycleId: revision.cycleId,
      kind: discoveryBrowserReceiptKind,
      contentHash: hash(receipt),
      artifactJson: json(receipt),
    },
  })
}
const processInstance = randomUUID()

export async function runDesignInspection(r: Reservation, client: PrismaClient) {
  const { run, plan, environmentId, origin, scopeHash } = r
  const { journeyId, targetProjectId, discoveryRevisionId } = run
  const where = { journeyId, targetProjectId, discoveryRevisionId }
  const pins = plan.recheck?.pins ?? plan.pins
  const probes = plan.probes.filter(p => !pins[p.id] && (!r.recoveryIds || r.recoveryIds.includes(p.id)))
  const routes = [...new Set(probes.flatMap(p => (p.detailRoute ? [p.route, p.detailRoute] : [p.route])))]
  const observerScope = {
    journeyId,
    targetProjectId,
    environmentId,
    origin,
    scopeHash,
    routes,
    allowSearch: plan.allowSearch || probes.some(p => p.kind === 'activate' || p.kind === 'type'),
    ...(plan.loadResources && { loadResources: true as const }),
  }
  const trace = { journeyId, attemptId: run.runId }
  let started = Date.now()
  const effect = async (event: ObserverEvent, status: 'RESERVED' | 'DONE' | 'INTERRUPTED') => {
    const before = status === 'RESERVED'
    const key = hash({ run, event })
    await client.$transaction(async tx => {
      await assertRun(tx, r, before ? null : key)
      const changed = await tx.journeyDesign.updateMany({
        where: { ...run, status: 'RUNNING', pendingOperation: before ? null : key },
        data: { pendingOperation: before ? key : null, version: { increment: 1 } },
      })
      if (changed.count !== 1) blocked()
      await checkpoint(tx, run, event.action, status, event)
    })
    if (before) started = Date.now()
    else logManagedJourney('design.operation', { ...trace, elapsedMs: Date.now() - started })
  }
  let cleanupUncertain = false
  try {
    await client.$transaction(async tx => {
      await assertRun(tx, r)
      for (const p of probes) {
        const candidate = await lookupCandidate(tx, targetProjectId, scopeHash, p)
        await checkpoint(tx, run, 'lookup_product_knowledge', candidate ? 'CANDIDATE' : 'MISS', {
          probeId: p.id,
          claimRevisionId: candidate?.id ?? null,
        })
      }
    })
    // Retry only acknowledged, read-only checks. Any thrown or uncertain
    // operation still takes the reconciliation path below.
    let remaining = probes
    for (let attempt = r.attemptOffset ?? 0; remaining.length && attempt < 3; attempt++) {
      const retry: typeof probes = []
      const interacted = new Set<string>()
      if (attempt) {
        await checkpoint(client, run, 'retry_inspection', 'RETRY_' + attempt, { probeIds: remaining.map(p => p.id) })
        await delay(500 * attempt)
      }
      // A blocked request permanently closes the guard on its page. Keep the
      // shared cache for passive reads, but never inherit a previous action's
      // timers, cookies, or failure when checking an independent example.
      const batches = observerScope.allowSearch
        ? remaining.map(p => [p])
        : routes.map(route => remaining.filter(p => p.route === route)).filter(batch => batch.length)
      for (const batch of batches) {
        // A visible check on a protected page stays passive beside actions on other pages.
        const batchScope = {
          ...observerScope,
          allowSearch: observerScope.allowSearch && !batch.every(p => p.kind === 'inspect' && !publicReadPath(p.route)),
        }
        const record = async (check: ObserverCheck) => {
          const probe = batch.find(p => p.id === check.probeId)
          if (!probe) blocked()
          await client.$transaction(async tx => {
            await assertRun(tx, r)
            if (
              attempt < 2 &&
              check.status === 'UNRESOLVED' &&
              retryableCheck(probe, check.reason, interacted.has(probe.id))
            ) {
              retry.push(probe)
              await checkpoint(tx, run, 'inspect_page', 'FAILED', {
                probeId: probe.id,
                reason: check.reason,
                observationIds: check.observationIds,
              })
              return
            }
            const reviewed = plan.recheck
              ? await tx.journeyVerification.findFirstOrThrow({
                  where: { ...where, id: plan.pins[probe.id], status: { in: ['VERIFIED', 'ACTION_OBSERVED'] } },
                })
              : undefined
            const result = await recordVerification(
              tx,
              run,
              scopeHash,
              probe,
              check,
              reviewed,
              plan.recheck?.answers?.[probe.id],
              attempt + 1,
            )
            if (result.status === 'VERIFIED' || result.status === 'ACTION_OBSERVED') pins[probe.id] = result.id
            if (r.retry) return
            await tx.journeyDesign.update({
              where: { journeyId },
              data: { planJson: json(plan), version: { increment: 1 } },
            })
          })
        }

        const browser = await startJourneyObserver().catch(() => null)
        if (!browser) {
          for (const probe of batch) await record(unresolvedCheck(probe, 'BROWSER_UNAVAILABLE'))
          continue
        }
        let navigation: ObserverEvent | undefined
        try {
          await observeJourney(
            browser.page,
            batchScope,
            batch.map(p =>
              p.fieldName && (p.kind === 'activate' || p.kind === 'type') && needsInteractionPermission(p.fieldName)
                ? { ...p, interactionApproved: true as const }
                : p,
            ),
            {
              effectGrant: attempt === (r.attemptOffset ?? 0) ? r.effectGrant : undefined,
              before: async event => {
                if (event.action !== 'navigate') interacted.add(event.probeId)
                await effect(event, 'RESERVED')
                if (event.action === 'navigate' && event.step === 1) navigation = event
              },
              after: async event => {
                navigation = undefined
                await effect(event, 'DONE')
              },
              cache: async reason => {
                await checkpoint(client, run, 'get_cached_page', reason)
                logManagedJourney('design.cache', { ...trace, reason })
              },
              observe: async observation => {
                const { digest, ...body } = observation
                if (
                  digest !== hash({ scope: batchScope, body, version: 1 }) ||
                  (!routes.includes(body.route) &&
                    !['submit', 'activate', 'fill'].includes(body.transition?.action ?? ''))
                )
                  blocked()
                await client.$transaction(async tx => {
                  await assertRun(tx, r)
                  const { id, route, generation, signature, capturedAt } = observation
                  await tx.journeyObservation.create({
                    data: {
                      ...run,
                      id,
                      route,
                      generation,
                      signature,
                      capturedAt: new Date(capturedAt),
                      scopeHash,
                      contextJson: json(r.context),
                      digest: hash(observation),
                      snapshotJson: json(observation),
                    },
                  })
                  await checkpoint(tx, run, 'inspect_page', body.complete ? 'OBSERVED' : 'INCOMPLETE', { id })
                })
              },
              check: record,
            },
          )
        } catch (error) {
          // The observer preserves a reservation on a lost HTTP response. Only
          // the first navigation of this isolated browser precedes all actions.
          if (!navigation || !(error instanceof Error) || error.message !== 'OBSERVER_EFFECT_UNCERTAIN') throw error
        } finally {
          cleanupUncertain = true
          await browser.close()
          cleanupUncertain = false
        }
        if (navigation) {
          // Release only the exact reservation, after the browser has closed.
          await effect(navigation, 'INTERRUPTED')
          for (const probe of batch) await record(unresolvedCheck(probe, 'DOCUMENT_UNAVAILABLE'))
        }
      }
      remaining = retry
    }
    return await client.$transaction(async tx => {
      const revision = await assertRun(tx, r)
      const status = (await tx.journeyDesignQuestion.count({ where: { ...where, open: true } })) ? 'QUESTIONS' : 'READY'
      await tx.journeyDesign.update({ where: { journeyId }, data: { status, version: { increment: 1 } } })
      if (r.retry) {
        if (status !== 'READY') blocked()
        return r.retry.finish(tx, run)
      }
      if (status === 'READY' && !plan.recheck) await seal(tx, r, revision)
      if (status === 'READY' && plan.recheck) {
        const successorHash = await requestSuccessorReview(tx, r)
        if (successorHash) return successorHash
        await checkpoint(tx, run, 'preparation_recheck', 'VERIFIED', {
          portfolioId: plan.recheck.portfolioId,
          pinsHash: hash(plan.recheck.pins),
        })
      }
      await checkpoint(tx, run, 'verify_scenario', status)
    })
  } catch (error) {
    await client.$transaction(async tx => {
      const current = await tx.journeyDesign.findFirst({ where: { ...run, status: 'RUNNING' } })
      if (!current) return
      const status = cleanupUncertain || current.pendingOperation ? 'UNKNOWN' : 'PAUSED'
      await tx.journeyDesign.update({ where: { journeyId }, data: { status, version: { increment: 1 } } })
      await checkpoint(tx, run, 'inspection', status)
      logManagedJourney('design.failed', { ...trace, reason: status, error })
    })
    blocked('Inspection stopped. Review the saved checkpoint before continuing.')
  }
}

// A changed binding never inherits the reviewed pin. Only the answered, freshly checked examples
// move to the successor. The original observation bundle and all portfolio decisions stay immutable.
async function requestSuccessorReview(tx: Db, r: Reservation) {
  const { plan, run } = r
  const { journeyId, targetProjectId, discoveryRevisionId } = run
  const recheck = plan.recheck!
  const replacements = await tx.journeyVerification.findMany({
    where: {
      journeyId,
      targetProjectId,
      discoveryRevisionId,
      scopeHash: r.scopeHash,
      status: 'VERIFIED',
      id: { in: Object.values(recheck.pins) },
      reason: 'SUCCESSOR_REVIEW_REQUIRED',
    },
  })
  if (!replacements.length) return
  plan.originalPins ??= { ...plan.pins }
  for (const replacement of replacements) {
    if (recheck.pins[replacement.probeId] !== replacement.id) blocked()
    plan.pins[replacement.probeId] = replacement.id
  }
  delete plan.recheck
  await tx.journeyDesign.update({ where: { journeyId }, data: { planJson: json(plan) } })
  await readVerifiedDesign(run, tx)
  const { requestVerifiedBindingReview } = await import('./quality-journey-service')
  return requestVerifiedBindingReview(tx, run, recheck.portfolioId, r.expectedStateHash)
}

export async function ensureDesignRecheck(
  input: { journeyId: string; targetProjectId: string; expectedStateHash: string },
  client: PrismaClient,
) {
  const { journeyId, targetProjectId, expectedStateHash } = input
  const scope = { journeyId, targetProjectId }
  const reservation = await client.$transaction(async tx => {
    const design = await tx.journeyDesign.findUnique({
      where: { journeyId },
      include: { journey: { include: { currentCoordinatorSession: true, activeDiscoveryRevision: true } } },
    })
    if (!design) return
    const journey = design.journey
    const owner = journey.currentCoordinatorSession
    const revision = journey.activeDiscoveryRevision
    const portfolioId = journey.activeScenarioPortfolioRevisionId
    if (
      !owner ||
      owner.generation === null ||
      owner.ownerPrincipalId !== 'appraise-local:' + targetProjectId ||
      !revision ||
      !portfolioId ||
      !design.environmentId ||
      !design.planJson ||
      design.pendingOperation ||
      design.status !== 'READY' ||
      journey.status !== 'ACTIVE' ||
      journey.stage !== 'AUTOMATION' ||
      journey.stateHash !== expectedStateHash ||
      journey.targetProjectId !== targetProjectId ||
      JSON.parse(journey.blockerIdsJson).length ||
      JSON.parse(journey.unresolvedQuestionIdsJson).length
    )
      blocked()
    const plan = planSchema.parse(JSON.parse(design.planJson))
    const run = { ...scope, discoveryRevisionId: revision.id, runId: randomUUID() }
    if (plan.recheck?.portfolioId === portfolioId) {
      await assertDesignRecheck(run, tx)
      return
    }
    await validateRecheckGrant(run, tx)
    plan.recheck = { portfolioId, pins: {} }
    const context = await designContext(journey, revision, design.environmentId, tx)
    const saved = await tx.journeyDesign.updateMany({
      where: { ...scope, status: 'READY', version: design.version, pendingOperation: null },
      data: { status: 'RUNNING', planJson: json(plan), version: { increment: 1 }, runId: run.runId },
    })
    if (!saved.count) blocked()
    return {
      run,
      environmentId: design.environmentId,
      plan,
      expectedStateHash,
      ownerId: owner.id,
      generation: owner.generation,
      ...context,
    }
  })
  if (reservation) {
    await runDesignInspection(reservation, client)
    await client.$transaction(tx => assertDesignRecheck(reservation.run, tx))
  }
}
