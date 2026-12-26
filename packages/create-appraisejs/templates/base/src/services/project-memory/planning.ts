import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { memoryRef, planningPage } from '@/lib/quality-journey/memory-scope'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { defaultManagedWorkerModel } from '@/lib/quality-journey/managed-worker-preferences'
import { ServiceError } from '@/services/shared/errors'
import { pagesFromBrief } from '@/services/coordinator/analysis-page-routes'
import { digest } from './contracts'
import { snapshot } from './ledger'
import type { Entry, RequestScope } from './types'

// This short-lived receipt verifies reviewed scope lines only. It cannot authorize a lookup.
type Review = { sourceVersion: string; fingerprint: string; expires: number; draftId?: string }
const runtime = globalThis as typeof globalThis & { appraisePlanReviews?: Map<string, Review> }
const reviews = (runtime.appraisePlanReviews ??= new Map<string, Review>())
type Selection = {
  projectId: string
  accountKey?: string
  model?: string | null
  objective: string
  browserGrant: AnalysisBrowserGrant
}
function fingerprint(selection: Selection, lines: string[]) {
  const {
    projectId,
    accountKey,
    model,
    objective,
    browserGrant: { environmentId, scopeVersion, baseUrl },
  } = selection
  return digest(
    projectId,
    accountKey,
    model ?? defaultManagedWorkerModel.CHATGPT,
    objective,
    environmentId,
    scopeVersion,
    baseUrl,
    [...lines].sort(),
  )
}
function approved(entry: Entry | undefined, route: string, environmentId: string) {
  return (
    entry?.kind === 'REQUIREMENT' &&
    entry.mode === 'DIRECT' &&
    entry.status === 'ESTABLISHED' &&
    entry.fresh &&
    entry.shareable &&
    entry.route === route &&
    entry.environmentId === environmentId
  )
}
export function validatePlanningPage(request: RequestScope) {
  if (!request.planning) return
  const { objective, browserGrant } = request.planning
  const page = planningPage(objective, browserGrant.baseUrl)
  const pages = pagesFromBrief(objective)
  if (
    !page ||
    pages?.length !== 1 ||
    new URL(pages[0]).pathname !== page.route ||
    request.environmentId !== browserGrant.environmentId ||
    request.route !== page.route ||
    request.question !== page.question
  )
    throw Error('Select a single page')
}
export function reviewedPlan(
  selection: Selection,
  entries: Entry[],
  checks?: { basis: string[]; checks: string[] },
  sourceVersion?: string,
) {
  if (!sourceVersion || checks?.basis.length !== 1) return
  const page = planningPage(selection.objective, selection.browserGrant.baseUrl)
  const id = checks.basis[0]
  const source = entries.find(e => e.id === id)
  if (!page || !source || !approved(source, page.route, selection.browserGrant.environmentId)) return
  const scope = checks.checks.map((text, i) => 'Memory [memory.' + id + '.' + i + '] ' + page.route + ' — ' + text)
  for (const [key, row] of reviews) if (row.expires <= Date.now()) reviews.delete(key)
  if (reviews.size >= 128) return
  const token = randomUUID()
  reviews.set(token, { sourceVersion, fingerprint: fingerprint(selection, scope), expires: Date.now() + 300000 })
  return { scope, token, sourceHref: source.href }
}
type Start = {
  targetProjectId: string
  draftId: string
  managedChatGptAccountKey?: string
  autonomy?: string
  browserGrant?: AnalysisBrowserGrant
  memoryToken?: string
}
type Draft = { managedWorkerProvider: string; managedWorkerModel?: string | null }
type Brief = { objective: string; includedScope?: string[]; environmentIds?: string[] }
function expired(): never {
  throw new ServiceError(
    'Project evidence changed or expired. Remove the checks and review the evidence again.',
    'CONFLICT',
  )
}
function checkSelection(input: Start, draft: Draft, brief: Brief) {
  const { browserGrant, managedChatGptAccountKey: accountKey } = input
  if (draft.managedWorkerProvider !== 'CHATGPT' || input.autonomy !== 'ASK' || !accountKey || !browserGrant) expired()
  if (brief.environmentIds?.length !== 1 || brief.environmentIds[0] !== browserGrant.environmentId) expired()
  return {
    projectId: input.targetProjectId,
    accountKey,
    browserGrant,
    objective: brief.objective,
    model: draft.managedWorkerModel,
  }
}
function verifyReceipt(input: Start, selection: Selection, lines: string[]) {
  const review = reviews.get(input.memoryToken ?? '')
  if (!review || review.expires <= Date.now() || review.fingerprint !== fingerprint(selection, lines)) expired()
  if (review.draftId && review.draftId !== input.draftId) expired()
  review.draftId = input.draftId
  return review.sourceVersion
}
export async function verifyMemoryStart(tx: Prisma.TransactionClient, input: Start, draft: Draft, brief: Brief) {
  const lines = brief.includedScope?.filter(memoryRef)
  if (!lines?.length) return
  const selection = checkSelection(input, draft, brief)
  const version = verifyReceipt(input, selection, lines)
  const view = await snapshot(tx, { projectId: selection.projectId, accountKey: selection.accountKey })
  const { environmentId, baseUrl } = selection.browserGrant
  const page = planningPage(brief.objective, baseUrl)
  const id = memoryRef(lines[0])?.split('.')[1]
  if (
    version !== view.sourceVersion ||
    view.limited ||
    !page ||
    !approved(
      view.entries.find(row => row.id === id),
      page.route,
      environmentId,
    )
  )
    expired()
}
