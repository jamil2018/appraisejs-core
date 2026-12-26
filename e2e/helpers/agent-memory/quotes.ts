import type { PrismaClient } from '@prisma/client'
import { currentBrowserPreview } from '@/services/coordinator/analysis-browser-grant'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import type { Evidence } from '@/services/project-memory/facts'

// Contract of this disposable shop's public quote controls. No arbitrary page
// prose, field contents, transcript, URLs or selector text enter the projection.
function wholeDollars(text: string) {
  const value = Number(text)
  return Number.isInteger(value) && String(value) === text && value > 0 && value <= 999
}

export function quote(name: string) {
  const [cart, dollars, currency, shipping, charge, ...rest] = name.split(' ')
  if (rest.length || cart !== 'Cart' || currency !== 'USD' || shipping !== 'shipping') return
  if (!wholeDollars(dollars)) return
  if (charge !== 'paid' && charge !== 'free') return
  return { dollars: +dollars, free: charge === 'free' }
}

type Preview = NonNullable<Awaited<ReturnType<typeof currentBrowserPreview>>>
function completeQuotePage(page: Preview['pages'][number]) {
  return !page.access && page.observed && !page.partial && ['/quotes', '/boundary'].includes(page.path)
}

async function eligiblePreview(
  db: PrismaClient,
  scope: { journeyId: string; targetProjectId: string },
  environmentId: string,
) {
  const preview = await currentBrowserPreview(db, scope)
  if (
    !preview ||
    preview.sensitiveStart ||
    preview.environmentId !== environmentId ||
    new URL(preview.origin).hostname !== '127.0.0.1'
  )
    return
  const artifact = await db.qualityJourneyArtifact.findFirst({
    where: { ...scope, kind: 'ANALYSIS_BROWSER_RESULT', identityKey: 'ANALYSIS_BROWSER_RESULT' },
    select: { id: true, createdAt: true, artifactJson: true, contentHash: true },
  })
  if (!artifact) return
  const payload = JSON.parse(artifact.artifactJson)
  if (
    hashCanonical(payload) !== artifact.contentHash ||
    hashCanonical(payload.body.pages) !== hashCanonical(preview.pages)
  )
    return
  return { preview, artifact }
}

export async function quoteEvidence(
  db: PrismaClient,
  scope: { journeyId: string; targetProjectId: string },
  shared: Pick<Evidence, 'feature' | 'featureId' | 'environment' | 'scope'>,
  environmentId: string,
): Promise<Evidence[]> {
  const result = await eligiblePreview(db, scope, environmentId)
  if (!result) return []
  const { preview, artifact } = result
  const facts: Evidence[] = []
  for (const page of preview.pages.filter(completeQuotePage)) {
    for (const [index, control] of page.controls.entries()) {
      if (!control.enabled || control.role !== 'button' || control.region !== 'main') continue
      const value = quote(control.name)
      if (!value) continue
      facts.push({
        ...shared,
        id: 'quote:' + artifact.id + ':' + preview.pages.indexOf(page) + ':' + index,
        subject: 'quote/USD/' + value.dollars,
        statement: control.name,
        source: 'Observed quote',
        kind: 'Observation',
        revision: artifact.id,
        recordedAt: artifact.createdAt.toISOString(),
        freshness: 'Current',
        href: '/quality-journeys/' + scope.journeyId + '?project=' + scope.targetProjectId,
      })
    }
  }
  return facts.slice(0, 6)
}
