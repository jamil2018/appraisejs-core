import type { PrismaClient } from '@prisma/client'
import type { z } from 'zod'
import { pageFromBrief } from './analysis-page-routes'
import { readBrowserGrant, checkBrowserScope, saveBrowserRecord, type previewPage } from './analysis-browser-grant'
import { readInternalWorkerAuthority } from './quality-journey-internal-worker-authority'
import { inspectAnalysisPage } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { observerScopeSchema } from './journey-observer-contract'

type Binding = Parameters<typeof readInternalWorkerAuthority>[0]
type PageEvidence = z.infer<typeof previewPage>
const pathSchema = observerScopeSchema.shape.routes.element
function candidates(objective: string) {
  const words = objective.match(/[\p{L}]{2,30}/gu)?.slice(0, 64) ?? []
  const labels = ['Search', 'Explore', 'Show stock', 'Inventory', 'Products', 'Find', 'Browse', 'Home']
  for (let i = 0; i < words.length; i++) {
    for (let length = 1; length <= 4 && i + length <= words.length; length++)
      labels.push(words.slice(i, i + length).join(' '))
  }
  const links = words
    .filter(
      word =>
        word.length >= 4 &&
        !/^(delete|remove|logout|login|reset|submit|create|update|cancel|unsubscribe|confirm|purchase|checkout|signout)$/i.test(
          word,
        ),
    )
    .map(word => '/' + word.toLowerCase())
  if (/search|find|browse/i.test(objective)) links.push('/explore', '/search', '/browse', '/products')
  return { labels, links }
}

export async function exploreBeforeAnalysis(
  client: PrismaClient,
  binding: Binding,
  requirementHash: string,
  objective: string,
  hints: string[],
  onInspect: (path: string) => Promise<void>,
) {
  const scope = { journeyId: binding.journeyId, targetProjectId: binding.targetProjectId }
  const saved = await readBrowserGrant(client, scope)
  if (!saved || saved.grant.requirementHash !== requirementHash) return
  const { grant, cycleId, hash } = saved
  const valid = async (tx: Parameters<typeof readInternalWorkerAuthority>[1]) => {
    const { journey } = await readInternalWorkerAuthority(binding, tx)
    if (journey.activeCycleId !== cycleId || journey.stage !== 'ANALYSIS') throw new Error('BROWSER_SCOPE_CHANGED')
    await checkBrowserScope(tx, scope, grant)
  }
  if (saved.pages) {
    await client.$transaction(valid)
    return saved.pages
  }
  // Unique reservation survives interruption. Follow-up questions only reuse settled observations.
  await client.$transaction(async tx => {
    await valid(tx)
    await saveBrowserRecord(tx, scope, cycleId, 'ANALYSIS_BROWSER_RESERVED', {
      grantHash: hash,
      attemptId: binding.attemptId,
    })
  })
  const base = new URL(grant.baseUrl)
  const explicit = pageFromBrief(objective)
  const paths =
    explicit === undefined
      ? [...hints, base.pathname]
      : explicit && new URL(explicit).origin === base.origin
        ? [new URL(explicit).pathname]
        : []
  const { labels, links } = candidates(objective)
  const queue = [...new Set(paths.filter(path => pathSchema.safeParse(path).success))]
  const pages: PageEvidence[] = []
  const visited = new Set<string>()
  while (queue.length && pages.length < 3) {
    const path = queue.shift()!
    if (visited.has(path)) continue
    visited.add(path)
    const browser = await startJourneyObserver()
    try {
      await onInspect(path)
      await client.$transaction(valid)
      const page = await inspectAnalysisPage(
        browser.page,
        {
          ...scope,
          environmentId: grant.environmentId,
          scopeHash: hash,
          origin: base.origin,
          routes: [...new Set([path, ...links])].filter(route => pathSchema.safeParse(route).success),
          allowSearch: false,
        },
        path,
        labels,
      )
      pages.push({ path, observed: Boolean(page), controls: page?.controls ?? [] })
      if (page) {
        const found = page.controls.some(
          control =>
            (control.role === 'searchbox' && /search|find/i.test(objective)) ||
            (control.name && objective.toLowerCase().includes(control.name.toLowerCase()) && control.role === 'button'),
        )
        if (
          found ||
          explicit ||
          (hints.length === 1 && path === hints[0] && !page.links.length && page.controls.length)
        )
          break
        queue.unshift(...page.links)
      }
    } finally {
      await browser.close()
    }
  }
  await client.$transaction(async tx => {
    await valid(tx)
    await saveBrowserRecord(tx, scope, cycleId, 'ANALYSIS_BROWSER_RESULT', { grantHash: hash, pages })
  })
  return pages
}
