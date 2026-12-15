import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { analysisBrowserGrant, type AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { anonymousBrowserScope, browserFields } from '../environment/journey-browser-scope'
import { ServiceError } from '../shared/errors'

type Db = Prisma.TransactionClient
type Scope = { journeyId: string; targetProjectId: string }
type RecordKind = 'ANALYSIS_BROWSER_GRANT' | 'ANALYSIS_BROWSER_RESERVED' | 'ANALYSIS_BROWSER_RESULT'
const grantSchema = analysisBrowserGrant.extend({ requirementHash: z.string() })
export const previewPage = z.object({
  path: z
    .string()
    .max(1024)
    .regex(/^\/(?!\/)[\w.~/-]*$/),
  observed: z.boolean(),
  controls: z
    .array(z.object({ role: z.string(), name: z.string().max(120), region: z.string(), enabled: z.boolean() }))
    .max(24),
})
const resultSchema = z.object({ grantHash: z.string(), pages: z.array(previewPage).max(3) })

export async function saveBrowserRecord(tx: Db, scope: Scope, cycleId: string, kind: RecordKind, body: unknown) {
  const id = 'qjb_' + randomUUID()
  const payload = { ...scope, cycleId, body }
  await tx.qualityJourneyArtifact.create({
    data: {
      id,
      artifactId: id,
      identityKey: kind,
      kind,
      ...scope,
      cycleId,
      contentHash: hashCanonical(payload),
      artifactJson: canonicalContractJson(payload),
    },
  })
}
async function record(tx: Db, scope: Scope, kind: RecordKind) {
  const row = await tx.qualityJourneyArtifact.findUnique({
    where: { journeyId_identityKey: { journeyId: scope.journeyId, identityKey: kind } },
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

export async function checkBrowserScope(tx: Db, scope: Scope, grant: AnalysisBrowserGrant) {
  const env = await tx.environment.findFirst({
    where: { id: grant.environmentId, targetProjectId: scope.targetProjectId, archivedAt: null },
    select: browserFields,
  })
  const current = env && anonymousBrowserScope(env)
  if (!current || current.baseUrl !== grant.baseUrl || current.scopeVersion !== grant.scopeVersion)
    throw new ServiceError('The environment changed. Review browser access again.', 'CONFLICT')
}

export async function grantAnalysisBrowser(
  tx: Db,
  scope: Scope,
  ids: string[] | undefined,
  requirementHash: string,
  input: AnalysisBrowserGrant,
) {
  const grant = analysisBrowserGrant.parse(input)
  const designer = await tx.journeyDesign.findFirst({
    where: scope,
    select: { journey: { select: { activeCycleId: true } } },
  })
  if (!designer || ids?.length !== 1 || ids[0] !== grant.environmentId)
    throw new ServiceError('Choose one eligible environment for browser access.', 'VALIDATION')
  await checkBrowserScope(tx, scope, grant)
  await saveBrowserRecord(tx, scope, designer.journey.activeCycleId, 'ANALYSIS_BROWSER_GRANT', {
    ...grant,
    requirementHash,
  })
}

export async function readBrowserGrant(tx: Db, scope: Scope) {
  const row = await record(tx, scope, 'ANALYSIS_BROWSER_GRANT')
  if (!row) return
  const grant = grantSchema.parse(row.body)
  const result = await record(tx, scope, 'ANALYSIS_BROWSER_RESULT')
  const preview = result && resultSchema.parse(result.body)
  if (preview && (result?.cycleId !== row.cycleId || preview.grantHash !== row.hash))
    throw new ServiceError('The browser observations do not match this Journey.', 'CONFLICT')
  return { grant, hash: row.hash, cycleId: row.cycleId, pages: preview?.pages }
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
    return { pages, recheck: grant.recheck, environmentId: grant.environmentId, origin: new URL(grant.baseUrl).origin }
}
