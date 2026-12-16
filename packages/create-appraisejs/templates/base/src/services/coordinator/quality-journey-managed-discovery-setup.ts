import type { Prisma, PrismaClient, QualityJourney } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { currentBrowserPreview } from './analysis-browser-grant'
import { analysisRouteHints, pageFromBrief } from './analysis-page-routes'
import { ROOT_MODULE_UUID } from '@/constants/form-opts/module-form-opts'
import { discoveryTargetUrlSchema } from '@/lib/quality-journey/discovery-target-url'
import {
  parseQualityJourneyRequirement,
  qualityJourneyIdentifierSchema,
  type QualityJourneyRequirement,
} from '@/lib/quality-journey'
import { createEnvironmentInTransaction } from '@/services/environment/environment-service'
import { createLocatorGroupInTransaction } from '@/services/locator-group/locator-group-service'
import { createModuleInTransaction } from '@/services/module/module-service'
import { ServiceError } from '@/services/shared/errors'
import {
  discoveryPrerequisites,
  getQualityJourneyDiscoveryPrerequisites,
  readDiscoveryRegistries,
  type DiscoveryPrerequisites,
} from './quality-journey-discovery-prerequisites'

type Scope = { journeyId: string; targetProjectId: string }
type Journey = Pick<QualityJourney, 'id' | 'targetProjectId' | 'hostingMode' | 'activeRevisionIdsJson'>
type Registries = Awaited<ReturnType<typeof readDiscoveryRegistries>>
type Db = PrismaClient | Prisma.TransactionClient

const targetBinding = z.object({
  environmentId: qualityJourneyIdentifierSchema,
  locatorGroupId: qualityJourneyIdentifierSchema,
})
export type DiscoveryTargetBinding = z.infer<typeof targetBinding>

export type AnalysisDiscoverySetup = DiscoveryPrerequisites & {
  needsTargetUrl?: boolean
  suggestedTargetUrl?: string
}

export function readAnalysisDiscoveryTarget(artifactJson: string): DiscoveryTargetBinding | undefined {
  return z.object({ discoveryTarget: targetBinding.optional() }).parse(JSON.parse(artifactJson)).discoveryTarget
}

async function readBrief(journey: Journey, db: Db) {
  const active = z.object({ journey: qualityJourneyIdentifierSchema }).parse(JSON.parse(journey.activeRevisionIdsJson))
  const revision = await db.qualityJourneyRevision.findFirstOrThrow({
    where: { id: active.journey, journeyId: journey.id },
    select: { contentJson: true },
  })
  return parseQualityJourneyRequirement(JSON.parse(revision.contentJson))
}

function eligibleEnvironments(registry: Registries, selected: string[]) {
  return registry.environments.filter(environment => !selected.length || selected.includes(environment.id))
}

function matchesTargetOrigin(environment: { baseUrl: string }, url: URL) {
  return URL.parse(environment.baseUrl)?.origin === url.origin
}

function suggestedTarget(registry: Registries, brief: QualityJourneyRequirement, setupRequired: boolean) {
  const selected = brief.environmentIds ?? []
  const environments = eligibleEnvironments(registry, selected)
  const target = pageFromBrief(brief.objective)
  if (target === null) return null
  if (target !== undefined) {
    const url = new URL(target)
    if (selected.length && !environments.some(environment => matchesTargetOrigin(environment, url))) return null
    return target
  }
  if (!setupRequired && !selected.length) return undefined
  if (environments.length !== 1) return null
  return discoveryTargetUrlSchema.safeParse(environments[0].baseUrl).data ?? null
}

/** Only a current human answer to the page question can prefill the editable approval target. */
async function answeredPage(journeyId: string, base: string | undefined, db: Db) {
  const row = await db.qualityJourneyAnalysisAnswer.findFirst({
    where: { journeyId, actor: 'USER', question: { questionId: 'target-page' }, correction: null },
    orderBy: { createdAt: 'desc' },
    select: { artifact: { select: { artifactJson: true } } },
  })
  if (!row) return
  const { answer } = z.object({ answer: z.string().trim() }).parse(JSON.parse(row.artifact.artifactJson))
  const candidate = base && /^\/(?!\/)/.test(answer) ? new URL(base).origin + answer : answer
  const url = discoveryTargetUrlSchema.safeParse(candidate).data
  if (url && (!base || new URL(base).origin === new URL(url).origin)) return url
}

/** A managed review asks for the target page only when the project does not already identify one. */
export async function getQualityJourneyAnalysisDiscoverySetup(
  scope: Scope,
  db: Db = prisma,
): Promise<AnalysisDiscoverySetup> {
  const journey = await db.qualityJourney.findFirstOrThrow({
    where: { id: scope.journeyId, targetProjectId: scope.targetProjectId },
    select: { id: true, targetProjectId: true, hostingMode: true, activeRevisionIdsJson: true },
  })
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1')
    return getQualityJourneyDiscoveryPrerequisites(scope.targetProjectId, db)
  const registry = await readDiscoveryRegistries(scope.targetProjectId, db)
  const prerequisites = discoveryPrerequisites(registry)
  const brief = await readBrief(journey, db)
  const environments = eligibleEnvironments(registry, brief.environmentIds ?? [])
  let url = suggestedTarget(registry, brief, !prerequisites.ready)
  if (pageFromBrief(brief.objective) === undefined && environments.length <= 1) {
    const base = discoveryTargetUrlSchema.safeParse(environments[0]?.baseUrl).data
    const answer = await answeredPage(scope.journeyId, base, db)
    if (answer && (base || (!brief.environmentIds?.length && !environments.length)))
      return { ready: true, missing: [], suggestedTargetUrl: answer }
    if (!base) return { ready: false, missing: [], needsTargetUrl: true }
    const preview = await currentBrowserPreview(db, scope)
    if (preview && preview.environmentId === environments[0]?.id && preview.origin === new URL(base).origin) {
      const observed = preview.pages.filter(page => page.observed && page.controls.length)
      const relevant = observed.filter(page =>
        page.controls.some(
          control =>
            (control.role === 'searchbox' && /search|find/i.test(brief.objective)) ||
            (control.name && brief.objective.toLowerCase().includes(control.name.toLowerCase())),
        ),
      )
      const pages = relevant.length ? relevant : observed
      const first = pages.find(p => p.path === new URL(base).pathname)
      const header = first?.controls.find(c => c.role === 'searchbox' && c.region === 'header' && c.enabled && c.name)
      if (
        header &&
        /search|find/i.test(brief.objective) &&
        pages.every(p =>
          p.controls.some(c => c.role === 'searchbox' && c.region === 'header' && c.name === header.name),
        )
      )
        return { ready: true, missing: [], suggestedTargetUrl: base }
      if (pages.length === 1) return { ready: true, missing: [], suggestedTargetUrl: new URL(pages[0].path, base).href }
    }
    const routes = await analysisRouteHints(scope.targetProjectId, brief.objective, registry.locatorGroups, db)
    if (routes.length === 1) url = discoveryTargetUrlSchema.safeParse(new URL(routes[0], base).href).data ?? null
    if (routes.length > 1) url = null
  }
  if (url === undefined) return prerequisites
  return url
    ? { ready: true, missing: [], suggestedTargetUrl: url }
    : { ready: false, missing: [], needsTargetUrl: true }
}

/** Called only after the exact human approval wins its Journey transaction. */
export async function prepareManagedAnalysisDiscoveryTarget(
  journey: Journey,
  requestedUrl: string | undefined,
  tx: Prisma.TransactionClient,
): Promise<DiscoveryTargetBinding | undefined> {
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1') {
    if (requestedUrl) throw new ServiceError('A page URL can only be selected for app-managed Journeys.', 'CONFLICT')
    return
  }
  const { targetProjectId } = journey
  const registry = await readDiscoveryRegistries(targetProjectId, tx)
  const brief = await readBrief(journey, tx)
  const selected = brief.environmentIds ?? []
  const target = requestedUrl ?? suggestedTarget(registry, brief, !discoveryPrerequisites(registry).ready)
  if (target === undefined) return
  const pageUrl = discoveryTargetUrlSchema.safeParse(target).data
  if (!pageUrl)
    throw new ServiceError('Which page should this Journey check? Enter its URL before approving.', 'CONFLICT')
  const url = new URL(pageUrl)
  const environment = await prepareTargetEnvironment(journey, registry, selected, url, tx)
  const group = await prepareTargetLocatorGroup(journey, registry, url.pathname, tx)
  return { environmentId: environment.id, locatorGroupId: group.id }
}

async function prepareTargetEnvironment(
  { id, targetProjectId }: Journey,
  registry: Registries,
  selected: string[],
  url: URL,
  tx: Prisma.TransactionClient,
) {
  const matchingOrigin = eligibleEnvironments(registry, selected).filter(environment =>
    matchesTargetOrigin(environment, url),
  )
  const matches =
    matchingOrigin.length > 1
      ? matchingOrigin.filter(environment => URL.parse(environment.baseUrl)?.href === url.href)
      : matchingOrigin
  if (matchingOrigin.length && matches.length !== 1)
    throw new ServiceError('More than one environment matches this page. Enter the exact environment URL.', 'CONFLICT')
  if (!matches.length && selected.length)
    throw new ServiceError('Choose a page in an environment selected in this Journey’s brief.', 'CONFLICT')

  if (matches[0]) return matches[0]
  const name = `Journey · ${url.host}`
  const collision = await tx.environment.findUnique({ where: { targetProjectId_name: { targetProjectId, name } } })
  return createEnvironmentInTransaction(
    tx,
    { name: collision ? `${name} (${id})` : name, baseUrl: url.origin },
    targetProjectId,
  )
}

async function prepareTargetLocatorGroup(
  { id, targetProjectId }: Journey,
  registry: Registries,
  route: string,
  tx: Prisma.TransactionClient,
) {
  const existingGroup = registry.locatorGroups
    .filter(group => group.route === route)
    .sort((left, right) => left.id.localeCompare(right.id))[0]
  if (existingGroup) return existingGroup

  const existingModule =
    registry.modules.length === 1
      ? registry.modules[0]
      : registry.modules.find(module => module.name === 'Journey checks')
  const destination =
    existingModule ??
    (await createModuleInTransaction(tx, { name: 'Journey checks', parentId: ROOT_MODULE_UUID }, targetProjectId))
  const name = `Journey · ${route}`
  const collision = await tx.locatorGroup.findUnique({ where: { targetProjectId_name: { targetProjectId, name } } })
  return createLocatorGroupInTransaction(
    tx,
    { name: collision ? `${name} (${id})` : name, moduleId: destination.id, route },
    targetProjectId,
  )
}
