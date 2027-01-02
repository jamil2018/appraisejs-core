import type { Prisma, PrismaClient, QualityJourney } from '@prisma/client'
import { z } from 'zod'

import { readCoverageNotes } from '@/services/reconciliation/feature-knowledge'
import prisma from '@/config/db-config'
import { currentBrowserPreview } from './analysis-browser-grant'
import { readCriteriaCheck } from './journey-design-preflight'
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
  // The other pages of a Journey that covers several.
  otherLocatorGroupIds: z.array(qualityJourneyIdentifierSchema).optional(),
})
export type DiscoveryTargetBinding = z.infer<typeof targetBinding>

export type AnalysisDiscoverySetup = DiscoveryPrerequisites & {
  needsTargetUrl?: boolean
  suggestedTargetUrl?: string
  /** Every page these criteria are checked on, when there are several. */
  pages?: string[]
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

type PreviewPages = NonNullable<Awaited<ReturnType<typeof currentBrowserPreview>>>['pages']

/** Whether every page has the header search field that the starting page shows. */
function sharedHeaderSearch(pages: PreviewPages, start: string) {
  const first = pages.find(p => p.path === start)
  const header = first?.controls.find(c => c.role === 'searchbox' && c.region === 'header' && c.enabled && c.name)
  return (
    !!header &&
    pages.every(p => p.controls.some(c => c.role === 'searchbox' && c.region === 'header' && c.name === header.name))
  )
}

/** The pages the criteria name. One page still gives way to the address in the brief, which a person can edit. */
function plannedTarget(
  pages: string[] = [],
  objective: string,
  preview?: Awaited<ReturnType<typeof currentBrowserPreview>>,
): AnalysisDiscoverySetup | undefined {
  if (pages.length > 1) return { ready: true, missing: [], suggestedTargetUrl: pages[0], pages }
  const named = pageFromBrief(objective)
  // The site sends visitors from the address in the brief to the page that was explored.
  const redirected = preview?.pages.some(page => page.redirectedFrom && preview.origin + page.redirectedFrom === named)
  if (pages[0] && (named === null || redirected)) return { ready: true, missing: [], suggestedTargetUrl: pages[0] }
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
  const checkedPages = (await readCriteriaCheck(db, scope))?.pages
  const preview = await currentBrowserPreview(db, scope)
  const planned = plannedTarget(checkedPages, brief.objective, preview)
  if (planned) return planned
  let url = suggestedTarget(registry, brief, !prerequisites.ready)
  if (pageFromBrief(brief.objective) === undefined && environments.length <= 1) {
    const base = discoveryTargetUrlSchema.safeParse(environments[0]?.baseUrl).data
    const answer = await answeredPage(scope.journeyId, base, db)
    if (answer && (base || (!brief.environmentIds?.length && !environments.length)))
      return { ready: true, missing: [], suggestedTargetUrl: answer }
    if (!base) return { ready: false, missing: [], needsTargetUrl: true }
    if (preview && preview.environmentId === environments[0]?.id && preview.origin === new URL(base).origin) {
      // A shared header also exists on the home page, even when only a deeper page supplies the test data.
      if (checkedPages?.length === 1 && new URL(checkedPages[0]).origin === preview.origin)
        return { ready: true, missing: [], suggestedTargetUrl: checkedPages[0] }
      const observed = preview.pages.filter(page => page.observed && page.controls.length)
      const relevant = observed.filter(page =>
        page.controls.some(
          control =>
            (control.role === 'searchbox' && /search|find/i.test(brief.objective)) ||
            (control.name && brief.objective.toLowerCase().includes(control.name.toLowerCase())),
        ),
      )
      const pages = relevant.length ? relevant : observed
      if (/search|find/i.test(brief.objective) && sharedHeaderSearch(pages, new URL(base).pathname))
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
  pages: string[] = [],
): Promise<DiscoveryTargetBinding | undefined> {
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1') {
    if (requestedUrl) throw new ServiceError('A page URL can only be selected for app-managed Journeys.', 'CONFLICT')
    return
  }
  const { targetProjectId } = journey
  const registry = await readDiscoveryRegistries(targetProjectId, tx)
  const brief = await readBrief(journey, tx)
  const selected = brief.environmentIds ?? []
  const target =
    requestedUrl ??
    (pages.length > 1 ? pages[0] : undefined) ??
    suggestedTarget(registry, brief, !discoveryPrerequisites(registry).ready)
  if (target === undefined) return
  const pageUrl = discoveryTargetUrlSchema.safeParse(target).data
  if (!pageUrl)
    throw new ServiceError('Which page should this Journey check? Enter its URL before approving.', 'CONFLICT')
  const url = new URL(pageUrl)
  const environment = await prepareTargetEnvironment(journey, registry, selected, url, tx)
  const group = await prepareTargetLocatorGroup(journey, registry, url.pathname, brief.objective, tx)
  const others = []
  for (const page of pages) {
    const route = new URL(page).pathname
    if (route !== url.pathname) others.push(await prepareOtherPage(journey, registry, route, group.moduleId, tx))
  }
  return {
    environmentId: environment.id,
    locatorGroupId: group.id,
    ...(others.length && { otherLocatorGroupIds: others }),
  }
}

/** Tests for every page of a Journey belong to the module chosen for its first page. */
async function prepareOtherPage(
  { id, targetProjectId }: Journey,
  registry: Registries,
  route: string,
  moduleId: string,
  tx: Prisma.TransactionClient,
) {
  const existing = registry.locatorGroups
    .filter(group => group.route === route && group.moduleId === moduleId)
    .sort((left, right) => left.id.localeCompare(right.id))[0]
  return (existing ?? (await createPageGroup(id, targetProjectId, route, moduleId, tx))).id
}

async function createPageGroup(
  journeyId: string,
  targetProjectId: string,
  route: string,
  moduleId: string,
  tx: Prisma.TransactionClient,
) {
  const name = `Journey · ${route}`
  const collision = await tx.locatorGroup.findUnique({ where: { targetProjectId_name: { targetProjectId, name } } })
  return createLocatorGroupInTransaction(
    tx,
    { name: collision ? `${name} (${journeyId})` : name, moduleId, route },
    targetProjectId,
    'journey',
  )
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

type DestinationModule = Pick<Registries['modules'][number], 'id' | 'name'>

function containsPhrase(text: string, phrase: string) {
  const words = phrase
    .trim()
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  if (!words.length) return false
  const terms = text
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  return terms.some((_, index) => words.every((word, offset) => terms[index + offset] === word))
}

/** Select only a module supported by the current brief or page route. Ambiguity must be resolved in Analysis. */
export function selectJourneyModule<T extends DestinationModule>(
  modules: readonly T[],
  objective: string,
  route: string,
): T | undefined {
  const eligible = modules.filter(module => module.name !== 'Journey checks')
  const matchedObjective = eligible.filter(module => containsPhrase(objective, module.name))
  const longestName = Math.max(0, ...matchedObjective.map(module => module.name.split(/[^\p{L}\p{N}]+/u).length))
  const fullObjective = matchedObjective.filter(module => module.name.split(/[^\p{L}\p{N}]+/u).length === longestName)
  const routeMatch = eligible.filter(module => containsPhrase(route, module.name))
  const suffixMatch = eligible.filter(module => {
    const words = module.name
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
    return words.length > 1 && words.at(-1)!.length >= 4 && containsPhrase(objective, words.at(-1)!)
  })
  const strongest = fullObjective.length ? fullObjective : routeMatch.length ? routeMatch : suffixMatch
  if (strongest.length > 1)
    throw new ServiceError(
      'More than one module matches this Journey. Choose a more specific feature or page.',
      'CONFLICT',
    )
  if (fullObjective.length === 1 && routeMatch.length === 1 && fullObjective[0]!.id !== routeMatch[0]!.id)
    throw new ServiceError(
      'The Journey feature and page match different modules. Choose the intended page.',
      'CONFLICT',
    )
  if (strongest.length) return strongest[0]
  if (modules.length === 1) return modules[0]
  return modules.find(module => module.name === 'Journey checks')
}

function namedDestination<T extends DestinationModule>(modules: readonly T[], objective: string) {
  const explicit =
    /^(?:(?:please )?(?:test|verify|check|validate|retest) (?:the )?)?([\p{L}\p{N}][\p{L}\p{N} -]{0,58}?) (?:feature|module)(?:[.!?]|$)/iu
      .exec(objective.trim())?.[1]
      ?.trim()
  const named = explicit ? modules.filter(m => m.name.toLowerCase() === explicit.toLowerCase()) : []
  if (named.length > 1)
    throw new ServiceError('Multiple modules match this feature. Choose the intended module.', 'CONFLICT')
  return { explicit, named: named[0] }
}

function checkMappedDestination(
  mapped: DestinationModule | undefined,
  inferred: DestinationModule | undefined,
  objective: string,
  route: string,
) {
  if (
    mapped &&
    inferred &&
    mapped.id !== inferred.id &&
    inferred.name !== 'Journey checks' &&
    (containsPhrase(objective, inferred.name) || containsPhrase(route, inferred.name))
  )
    throw new ServiceError(
      'The saved mapping conflicts with this Journey. Clarify the feature or update its module mapping in Chat.',
      'CONFLICT',
    )
}

function specificDestination(
  matching: DestinationModule,
  chosen: boolean,
  objective: string,
  route: string,
  count: number,
) {
  return (
    matching.name !== 'Journey checks' &&
    (chosen || containsPhrase(objective, matching.name) || containsPhrase(route, matching.name) || count > 1)
  )
}

// One page may host several independent features. A saved route never overrides a specific destination.
export function chooseGroupDestination<T extends DestinationModule, G extends { moduleId: string }>(
  modules: readonly T[],
  groups: readonly G[],
  objective: string,
  route: string,
  mapped?: T,
) {
  const { explicit, named } = namedDestination(modules, objective)
  const inferred = selectJourneyModule(modules, objective, route)
  checkMappedDestination(mapped, inferred, objective, route)
  const chosen = mapped ?? named
  const matching = chosen ?? inferred
  if (matching && specificDestination(matching, Boolean(chosen), objective, route, modules.length))
    return { group: groups.find(g => g.moduleId === matching.id), module: matching, name: matching.name }
  if (explicit && !/\b(?:and|or|then|with)\b/i.test(explicit))
    return { name: explicit[0].toUpperCase() + explicit.slice(1), group: undefined, module: undefined }
  if (new Set(groups.map(group => group.moduleId)).size > 1)
    throw new ServiceError('Multiple modules own this page. Specify the feature in the brief.', 'CONFLICT')
  return { group: groups[0], module: matching, name: 'Journey checks' }
}

async function prepareTargetLocatorGroup(
  { id, targetProjectId }: Journey,
  registry: Registries,
  route: string,
  objective: string,
  tx: Prisma.TransactionClient,
) {
  const existingGroups = registry.locatorGroups
    .filter(group => group.route === route)
    .sort((left, right) => left.id.localeCompare(right.id))
  const { modules } = await readCoverageNotes(tx, targetProjectId)
  const mapped = new Set([...modules].filter(([phrase]) => containsPhrase(objective, phrase)).map(([, id]) => id))
  const candidates = registry.modules.filter(m => mapped.has(m.id))
  if (candidates.length > 1)
    throw new ServiceError('Multiple saved feature mappings match this Journey. Narrow the brief.', 'CONFLICT')
  const selection = chooseGroupDestination(registry.modules, existingGroups, objective, route, candidates[0])
  if (selection.group) return selection.group
  const destination =
    selection.module ??
    (await createModuleInTransaction(
      tx,
      { name: selection.name, parentId: ROOT_MODULE_UUID },
      targetProjectId,
      'journey',
    ))
  return createPageGroup(id, targetProjectId, route, destination.id, tx)
}
