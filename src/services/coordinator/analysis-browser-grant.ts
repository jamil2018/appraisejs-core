import { publicExampleSchema } from '@/lib/quality-journey/designer'
import { readingPath } from './journey-reading-path'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { analysisBrowserGrant, type AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { journeyStartScope, anonymousBrowserScope, browserFields } from '../environment/journey-browser-scope'
import { ServiceError } from '../shared/errors'
import { pagesFromBrief } from './analysis-page-routes'
import { observerScopeSchema } from './journey-observer-contract'

type Db = Prisma.TransactionClient
type Scope = { journeyId: string; targetProjectId: string }
type RecordKind =
  'ANALYSIS_BROWSER_GRANT' | 'ANALYSIS_BROWSER_RESERVED' | 'ANALYSIS_BROWSER_RESULT' | 'BROWSER_PAGE_PERMISSION'
const maximumPages = 8
const grantSchema = analysisBrowserGrant.extend({
  requirementHash: z.string(),
  startPath: observerScopeSchema.shape.routes.element.optional(),
  // Every page the brief names, starting page first. Absent when it names only the starting page.
  pages: observerScopeSchema.shape.routes.element.array().min(2).max(maximumPages).optional(),
  extended: z.literal(true).optional(),
  onDemandSignIn: z.literal(true).optional(),
  // Journeys started before page text was shared keep sharing control names only.
  pageText: z.literal(true).optional(),
  sensitiveStart: z.literal(true).optional(),
})
export const previewPage = z.object({
  path: z
    .string()
    .max(1024)
    .regex(/^\/(?!\/)[\w.~/-]*$/),
  observed: z.boolean(),
  access: z.literal('PROJECT_SESSION').optional(),
  // The address in the brief or menu that opened this page.
  redirectedFrom: z.string().max(1024).optional(),
  headings: z.array(z.string().max(300)).max(40).optional(),
  text: z.array(z.string().max(300)).max(160).optional(),
  partial: z.literal(true).optional(),
  limitations: z.array(z.string().max(32)).max(16).optional(),
  examples: publicExampleSchema.omit({ word: true }).array().max(6).optional(),
  controls: z
    .array(z.object({ role: z.string(), name: z.string().max(120), region: z.string(), enabled: z.boolean() }))
    .max(96),
})
const resultSchema = z.object({ grantHash: z.string(), pages: z.array(previewPage).max(8) })

export async function saveBrowserRecord(
  tx: Db,
  scope: Scope,
  cycleId: string,
  kind: RecordKind,
  body: unknown,
  suffix = '',
) {
  const id = 'qjb_' + randomUUID()
  const payload = { ...scope, cycleId, body }
  await tx.qualityJourneyArtifact.create({
    data: {
      id,
      artifactId: id,
      identityKey: kind + suffix,
      kind,
      ...scope,
      cycleId,
      contentHash: hashCanonical(payload),
      artifactJson: canonicalContractJson(payload),
    },
  })
}
async function record(tx: Db, scope: Scope, kind: RecordKind, suffix = '') {
  const row = await tx.qualityJourneyArtifact.findUnique({
    where: { journeyId_identityKey: { journeyId: scope.journeyId, identityKey: kind + suffix } },
  })
  if (!row) return
  const payload = JSON.parse(row.artifactJson)
  if (
    row.kind !== kind ||
    row.targetProjectId !== scope.targetProjectId ||
    payload.journeyId !== scope.journeyId ||
    payload.targetProjectId !== scope.targetProjectId ||
    payload.cycleId !== row.cycleId ||
    hashCanonical(payload) !== row.contentHash
  )
    throw new ServiceError('Browser permission could not be verified.', 'CONFLICT')
  return { hash: row.contentHash, cycleId: row.cycleId, body: payload.body as unknown }
}

async function browserEnvironment(tx: Db, scope: Scope, environmentId: string, onDemand = false) {
  const env = await tx.environment.findFirst({
    where: { id: environmentId, targetProjectId: scope.targetProjectId, archivedAt: null },
    select: browserFields,
  })
  if (!env) return
  return onDemand ? journeyStartScope(env) : anonymousBrowserScope(env)
}

export async function checkBrowserScope(tx: Db, scope: Scope, grant: AnalysisBrowserGrant & { onDemandSignIn?: true }) {
  const current = await browserEnvironment(tx, scope, grant.environmentId, grant.onDemandSignIn || !!grant.sessionId)
  if (!current || current.baseUrl !== grant.baseUrl || current.scopeVersion !== grant.scopeVersion)
    throw new ServiceError('The environment changed. Review browser access again.', 'CONFLICT')
}

function briefPages(objective: string, base: URL) {
  const explicit = pagesFromBrief(objective)
  if (explicit === undefined) return [base]
  const pages = explicit?.map(page => new URL(page))
  if (
    !pages?.every(
      page =>
        page.origin === base.origin &&
        readingPath(page.pathname) &&
        observerScopeSchema.shape.routes.element.safeParse(page.pathname).success,
    )
  )
    throw new ServiceError(
      'Use read-only addresses on the selected environment, without a query or fragment. All pages in a Journey must be on the same site.',
      'VALIDATION',
    )
  if (pages.length > maximumPages)
    throw new ServiceError(
      `This brief names ${pages.length} pages. A Journey can cover ${maximumPages}. Start another Journey for the others.`,
      'VALIDATION',
    )
  return pages
}

export async function grantAnalysisBrowser(
  tx: Db,
  scope: Scope,
  requirement: { environmentIds?: string[]; objective: string },
  requirementHash: string,
  input?: AnalysisBrowserGrant,
) {
  const ids = requirement.environmentIds
  if (ids?.length !== 1) throw new ServiceError('Select one environment for browser exploration.', 'VALIDATION')
  const current = await browserEnvironment(tx, scope, ids[0], true)
  if (!current)
    throw new ServiceError('Select an active environment or reconnect its exploration session.', 'VALIDATION')
  const displayed = input && analysisBrowserGrant.parse(input)
  if (
    displayed &&
    (displayed.sessionId ||
      displayed.environmentId !== current.environmentId ||
      displayed.baseUrl !== current.baseUrl ||
      displayed.scopeVersion !== current.scopeVersion)
  )
    throw new ServiceError('The environment changed. Review browser access again.', 'CONFLICT')
  const grant = { ...current, recheck: true }
  const base = new URL(grant.baseUrl)
  const pages = briefPages(requirement.objective, base)
  const [start] = pages
  if (!readingPath(start.pathname) || !observerScopeSchema.shape.routes.element.safeParse(start.pathname).success)
    throw new ServiceError(
      'Use a read-only starting URL on the selected environment without a query or fragment.',
      'VALIDATION',
    )
  const designer = await tx.journeyDesign.findFirstOrThrow({
    where: scope,
    select: { journey: { select: { activeCycleId: true } } },
  })
  await saveBrowserRecord(tx, scope, designer.journey.activeCycleId, 'ANALYSIS_BROWSER_GRANT', {
    ...grant,
    extended: true,
    onDemandSignIn: true,
    pageText: true,
    startPath: start.pathname,
    ...(pages.length > 1 && { pages: pages.map(page => page.pathname) }),
    ...(sensitiveBrief(requirement.objective) && { sensitiveStart: true }),
    requirementHash,
  })
}

export async function readBrowserGrant(tx: Db, scope: Scope) {
  const row = await record(tx, scope, 'ANALYSIS_BROWSER_GRANT')
  if (!row) return
  const grant = grantSchema.parse(row.body)
  const result =
    (await record(tx, scope, 'ANALYSIS_BROWSER_RESULT', ':recovered')) ??
    (await record(tx, scope, 'ANALYSIS_BROWSER_RESULT'))
  const preview = result && resultSchema.parse(result.body)
  if (preview && (result?.cycleId !== row.cycleId || preview.grantHash !== row.hash))
    throw new ServiceError('The browser observations do not match this Journey.', 'CONFLICT')
  return { grant, hash: row.hash, cycleId: row.cycleId, pages: preview?.pages }
}

// Older inspections have one unsuffixed reservation. Each explicit retry has its own
// immutable reservation, so an interrupted or duplicate worker cannot reuse it.
export async function assertFailedInspection(
  tx: Db,
  scope: Scope,
  attemptId: string,
  cycleId: string,
  revisionId: string,
) {
  const saved = await readBrowserGrant(tx, scope)
  const reserved =
    (await record(tx, scope, 'ANALYSIS_BROWSER_RESERVED', ':' + attemptId)) ??
    (await record(tx, scope, 'ANALYSIS_BROWSER_RESERVED'))
  const body = z
    .object({ attemptId: z.literal(attemptId), grantHash: z.string() })
    .strict()
    .safeParse(reserved?.body)
  if (
    !saved ||
    saved.cycleId !== cycleId ||
    reserved?.cycleId !== cycleId ||
    !body.success ||
    body.data.grantHash !== saved.hash ||
    saved.pages?.some(page => page.observed) ||
    !(await tx.qualityJourneyRevision.count({
      where: { id: revisionId, journeyId: scope.journeyId, contentHash: saved.grant.requirementHash },
    }))
  )
    throw new ServiceError('The failed inspection no longer matches this Journey.', 'CONFLICT')
  await checkBrowserScope(tx, scope, saved.grant)
}

export async function currentBrowserPreview(tx: Db, scope: Scope) {
  const saved = await readBrowserGrant(tx, scope)
  if (!saved?.pages) return
  const { grant, pages, cycleId } = saved
  const journey = await tx.qualityJourney.findFirst({
    where: { id: scope.journeyId, targetProjectId: scope.targetProjectId, activeCycleId: cycleId },
    select: { activeRevisionIdsJson: true },
  })
  if (!journey) return
  const revision = await tx.qualityJourneyRevision.findFirst({
    where: {
      id: JSON.parse(journey.activeRevisionIdsJson).journey,
      journeyId: scope.journeyId,
      contentHash: grant.requirementHash,
    },
    select: { id: true },
  })
  if (!revision) return
  const current = await checkBrowserScope(tx, scope, grant).then(
    () => true,
    error => {
      if (error instanceof ServiceError) return false
      throw error
    },
  )
  if (current)
    return {
      pages,
      ...(grant.sensitiveStart && { sensitiveStart: grant.sensitiveStart }),
      recheck: grant.recheck,
      environmentId: grant.environmentId,
      origin: new URL(grant.baseUrl).origin,
    }
}

// Classify the brief locally and store only a risk marker in the grant.
export function sensitiveBrief(objective: string) {
  return /\b(?:personal (?:data|details|information)|(?:credit|debit) card|medical (?:history|records?)|bank (?:account|statement)|private (?:messages?|data|profile)|billing (?:details|information)|order history|social security|tax returns?|passwords?|api keys?|access tokens?|payroll|my (?:account|profile|orders|messages))\b/i.test(
    objective,
  )
}

// Inspect only the route, never a query, a field value or arbitrary page text.
export function sensitivePage(origin: string, path: string) {
  const parts = (new URL(origin).hostname + '/' + path)
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
  return (
    parts.some(part =>
      /^(?:me|my|users?|members?|accounts?|profiles?|settings|security|private|admin|dashboard|passwords?|secrets?|tokens?|keys?|auth|oauth|login|signin|signup|billing|payments?|cards?|checkout|orders?|invoices?|wallet|banking|bank|financial|finance|transactions?|mail|inbox|messages?|chat|patients?|medical|health|records?|payroll|employees?|customers?|clients?|contacts?|addresses?|personal|confidential|\d{4,}|[0-9a-f]{8,})$/.test(
        part,
      ),
    ) || /\/(?:sign[-_]in|sign[-_]up|log[-_]in)(?:\/|$)/i.test(path)
  )
}

type BrowserPageRequest = { page: string; fingerprint: string; action?: string }

type BrowserJourney = {
  activeCycleId: string
  managedWorkerProvider: string
  managedChatGptAccountKey?: string | null
}
type Interaction = { label: string; binding: string }

export async function pendingBrowserPage(
  tx: Db,
  scope: Scope,
  journey: BrowserJourney,
  route?: string,
  interaction?: Interaction,
): Promise<BrowserPageRequest | undefined> {
  const saved = await readBrowserGrant(tx, scope)
  if (!saved || saved.cycleId !== journey.activeCycleId) {
    if (interaction) throw new ServiceError('Action no longer has an active Journey.', 'CONFLICT')
    return
  }
  const base = new URL(saved.grant.baseUrl)
  const pages = saved.grant.pages ?? [saved.grant.startPath ?? base.pathname]
  // Without a route, exploration needs permission for each page that the brief names.
  for (const path of route === undefined ? pages : [route]) {
    const sensitiveStart = saved.grant.sensitiveStart && pages.includes(path)
    if (!interaction && !sensitiveStart && !sensitivePage(base.origin, path)) continue
    const request = await missingPermission(tx, scope, journey, saved, base.origin + path, interaction)
    if (request) return request
  }
}

async function missingPermission(
  tx: Db,
  scope: Scope,
  journey: BrowserJourney,
  saved: NonNullable<Awaited<ReturnType<typeof readBrowserGrant>>>,
  page: string,
  interaction?: Interaction,
): Promise<BrowserPageRequest | undefined> {
  await checkBrowserScope(tx, scope, saved.grant)
  const fingerprint = hashCanonical({
    grant: saved.hash,
    ...(interaction && { interaction }),
    page,
    provider: journey.managedWorkerProvider,
    account: journey.managedChatGptAccountKey ?? null,
    cycleId: saved.cycleId,
  })
  const allowed = await record(tx, scope, 'BROWSER_PAGE_PERMISSION', ':' + fingerprint)
  if (allowed?.cycleId === saved.cycleId && allowed.body === fingerprint) return
  return { page, fingerprint, ...(interaction && { action: interaction.label }) }
}
