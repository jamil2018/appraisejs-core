import { setTimeout as delay } from 'node:timers/promises'
import type { PrismaClient } from '@prisma/client'
import type { z } from 'zod'
import { projectDocumentReader, projectSession } from './project-exploration-session'
import { readingPath } from './journey-reading-path'
import { matchingRoutes, pagesFromBrief } from './analysis-page-routes'
import {
  sensitivePage,
  pendingBrowserPage,
  readBrowserGrant,
  checkBrowserScope,
  saveBrowserRecord,
  type previewPage,
} from './analysis-browser-grant'
import { readInternalWorkerAuthority } from './quality-journey-internal-worker-authority'
import { inspectAnalysisPage } from './journey-observer'
import { startJourneyObserver } from './journey-observer-runtime'
import { publicReadPath } from '../../../packages/cucumber-runtime/src/verified-navigation'
import { observerScopeSchema } from './journey-observer-contract'

type Binding = Parameters<typeof readInternalWorkerAuthority>[0]
type PageEvidence = z.infer<typeof previewPage>
// Only passive reads are repeated after these.
const passiveFailures = [
  'OBSERVER_EFFECT_UNCERTAIN',
  'DOCUMENT_UNAVAILABLE',
  'REQUEST_FAILED',
  'RESOURCE_UNAVAILABLE',
  'CAPTURE_UNAVAILABLE',
  'UNSTABLE_PAGE',
  'NO_PUBLIC_CONTROLS',
]
/** Explores pages that share words with the brief first, and one page of each kind, such as one product. */
function nextPages(links: string[], objective: string, known: Iterable<string>) {
  const kind = (path: string) => path.replace(/\/[^/]*\d[^/]*(?=\/|$)/g, '/#')
  const kinds = new Set(Array.from(known, kind))
  const wanted = new Set(matchingRoutes(objective, links))
  return [...links.filter(link => wanted.has(link)), ...links.filter(link => !wanted.has(link))].filter(link => {
    const seen = kinds.has(kind(link))
    kinds.add(kind(link))
    return !seen
  })
}
const pathSchema = observerScopeSchema.shape.routes.element
function candidates(objective: string, extended: boolean) {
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
  if (extended) {
    const navigation = [
      'Catalog',
      'Products',
      'Category',
      'Categories',
      'Listings',
      'Articles',
      'Posts',
      'Shop',
      'Help',
      'Docs',
      'Guides',
      'Inventory',
      'Library',
      'Resources',
      'Support',
      'News',
      'Search',
      'Browse',
      'Explore',
      'Home',
      'Pricing',
      'Features',
      'Collections',
    ]
    labels.push(
      ...navigation,
      'Filter',
      'Sort',
      'Next',
      'Previous',
      'Clear',
      'Show more',
      'Search products',
      'Search articles',
      'Search posts',
    )
    links.push(...navigation.map(word => '/' + word.toLowerCase()))
  }
  return { labels, links }
}

export async function exploreBeforeAnalysis(
  client: PrismaClient,
  binding: Binding,
  requirementHash: string,
  objective: string,
  hints: string[],
  onInspect: (path: string, retry?: 1 | 2) => Promise<void>,
  browserRetry = false,
) {
  const scope = { journeyId: binding.journeyId, targetProjectId: binding.targetProjectId }
  const saved = await readBrowserGrant(client, scope)
  // Journeys predating mandatory exploration never acquire new permission on resume.
  if (!saved) return
  if (saved.grant.requirementHash !== requirementHash) throw new Error('BROWSER_SCOPE_CHANGED')
  const { grant, cycleId, hash } = saved
  const valid = async (tx: Parameters<typeof readInternalWorkerAuthority>[1]) => {
    const { journey } = await readInternalWorkerAuthority(binding, tx)
    if (journey.activeCycleId !== cycleId || journey.stage !== 'ANALYSIS') throw new Error('BROWSER_SCOPE_CHANGED')
    await checkBrowserScope(tx, scope, grant)
    if (await pendingBrowserPage(tx, scope, journey)) throw new Error('PAGE_PERMISSION_REQUIRED')
  }
  if (saved.pages && (!browserRetry || saved.pages.some(page => page.observed))) {
    await client.$transaction(valid)
    return saved.pages
  }
  // Unique reservation survives interruption. Follow-up questions only reuse settled observations.
  await client.$transaction(async tx => {
    await valid(tx)
    await saveBrowserRecord(
      tx,
      scope,
      cycleId,
      'ANALYSIS_BROWSER_RESERVED',
      {
        grantHash: hash,
        attemptId: binding.attemptId,
      },
      browserRetry ? ':' + binding.attemptId : '',
    )
  })
  const base = new URL(grant.baseUrl)
  const start = grant.startPath ?? base.pathname
  const extended = !!grant.extended
  const named = grant.pages ?? []
  const allowed = (path: string) =>
    readingPath(path) &&
    (path === start || named.includes(path) || (!grant.sensitiveStart && !sensitivePage(base.origin, path)))
  const explicit = pagesFromBrief(objective)
  const paths =
    explicit === undefined
      ? extended
        ? [start, ...hints]
        : [...hints, base.pathname]
      : grant.pages
        ? grant.pages
        : explicit && new URL(explicit[0]).origin === base.origin
          ? [new URL(explicit[0]).pathname]
          : []
  const { labels, links } = candidates(objective, extended)
  const queue = [...new Set(paths.filter(path => pathSchema.safeParse(path).success))]
  const pages: PageEvidence[] = []
  const visited = new Set<string>()
  const redirects = new Map<string, string>()
  const deadline = Date.now() + 35000
  while (queue.length && visited.size < (extended ? 8 : 3) && (!pages.length || Date.now() < deadline)) {
    const path = queue.shift()!
    if (!allowed(path) || visited.has(path)) continue
    visited.add(path)
    const optional = extended && pages.some(p => p.observed)
    const requiresAccess =
      grant.onDemandSignIn && (!optional || named.includes(path)) && needsSignedInExploration(objective)
    let signedSession = grant.sessionId
    let page: Awaited<ReturnType<typeof inspectAnalysisPage>>
    for (const retry of [0, 1, 2] as const) {
      await onInspect(path, retry || undefined)
      if (retry) await delay(500 * 2 ** (retry - 1))
      await client.$transaction(valid)
      if (requiresAccess) {
        const current = projectSession(scope.targetProjectId, grant)
        if (!current?.ready) throw new Error('SIGN_IN_REQUIRED')
        signedSession = current.id
      }
      const inspect = async () => {
        const browser = await startJourneyObserver({ ...scope, signedIn: !!signedSession || !!grant.sensitiveStart })
        try {
          return await inspectAnalysisPage(
            browser.page,
            {
              ...scope,
              environmentId: grant.environmentId,
              scopeHash: hash,
              origin: base.origin,
              routes: [...new Set([path, ...links])]
                .filter(allowed)
                .filter(route => pathSchema.safeParse(route).success),
              allowSearch: false,
            },
            path,
            labels,
            'analysis',
            {
              extended,
              collectExamples: extended && !signedSession && !grant.sensitiveStart && !sensitivePage(base.origin, path),
              // Only what any signed-out visitor sees.
              collectText: grant.pageText && !signedSession,
              ...(signedSession && {
                readDocument: projectDocumentReader(
                  scope.targetProjectId,
                  { ...grant, sessionId: signedSession },
                  path,
                ),
              }),
            },
          )
        } finally {
          await browser.close()
        }
      }
      try {
        try {
          page = await inspect()
        } catch (error) {
          if (
            optional ||
            signedSession ||
            !grant.onDemandSignIn ||
            !(error instanceof Error) ||
            error.message !== 'SIGN_IN_REQUIRED'
          )
            throw error
          const current = projectSession(scope.targetProjectId, grant)
          if (!current?.ready) throw error
          signedSession = current.id
          page = await inspect()
        }
        if (page) break
      } catch (error) {
        const destination = error instanceof Error && error.message === 'REDIRECT_BLOCKED' && error.cause
        if (typeof destination === 'string' && destination !== path && !signedSession) {
          if (pathSchema.safeParse(destination).success && allowed(destination) && !visited.has(destination)) {
            redirects.set(destination, path)
            if (!queue.includes(destination)) queue.unshift(destination)
            break
          }
        }
        if (
          optional &&
          error instanceof Error &&
          [
            'DOCUMENT_UNAVAILABLE',
            'REDIRECT_BLOCKED',
            'SIGN_IN_REQUIRED',
            'CAPTURE_UNAVAILABLE',
            'NO_PUBLIC_CONTROLS',
            'RESOURCE_UNAVAILABLE',
            'UNSTABLE_PAGE',
            'FRAME_PRESENT',
            'REQUEST_FAILED',
            'OBSERVER_EFFECT_UNCERTAIN',
            'UNAPPROVED_REQUEST',
            'UNAPPROVED_CONNECTION',
          ].includes(error.message)
        ) {
          // One unavailable page never hides the others. A page the brief names is tried again first.
          if (named.includes(path) && retry < 2 && passiveFailures.includes(error.message)) continue
          break
        }
        // Only repeat passive reads. Scope, redirects, sign-in and policy failures stop immediately.
        if (!(error instanceof Error) || !passiveFailures.includes(error.message) || retry === 2) throw error
      }
    }
    // The page it sends visitors to is explored in its place.
    if (!page && [...redirects.values()].includes(path)) continue
    const from = redirects.get(path)
    pages.push({
      path,
      ...(from && { redirectedFrom: from }),
      ...(signedSession && { access: 'PROJECT_SESSION' as const }),
      observed: Boolean(page),
      controls: page?.controls ?? [],
      ...(page?.examples?.length && { examples: page.examples }),
      ...(page?.headings?.length && { headings: page.headings }),
      ...(page?.text?.length && { text: page.text }),
      ...(page?.partial && { partial: true as const, limitations: page.issues }),
    })
    if (Buffer.byteLength(JSON.stringify(pages)) > 120 * 1024) {
      pages.pop()
      break
    }
    if (page && extended) {
      if (grant.sensitiveStart || sensitivePage(base.origin, path)) {
        if (named.length) continue
        break
      }
      const links = page.links.filter(link => allowed(link) && publicReadPath(link))
      queue.push(...nextPages(links, objective, [...visited, ...queue]))
      continue
    }
    if (page) {
      const found = page.controls.some(
        control =>
          (control.role === 'searchbox' && /search|find/i.test(objective)) ||
          (control.name && objective.toLowerCase().includes(control.name.toLowerCase()) && control.role === 'button'),
      )
      if (found || explicit || (hints.length === 1 && path === hints[0] && !page.links.length && page.controls.length))
        break
      queue.unshift(...page.links)
    }
  }
  await client.$transaction(async tx => {
    await valid(tx)
    // Keep any old, unsuccessful result as evidence. Only a verified page can supersede it.
    if (pages.some(page => page.observed))
      await saveBrowserRecord(
        tx,
        scope,
        cycleId,
        'ANALYSIS_BROWSER_RESULT',
        { grantHash: hash, pages },
        saved.pages ? ':recovered' : '',
      )
  })
  return pages
}

export function needsSignedInExploration(brief: string) {
  if (/\b(?:signed[- ]out|logged[- ]out|anonymous|unauthenticated|without (?:logging|signing) in|guest)\b/i.test(brief))
    return false
  return /\b(?:as (?:an? )?(?:signed[- ]in|logged[- ]in|authenticated) (?:user|customer|member)|requires? (?:sign[- ]?in|log[- ]?in|authentication)|after (?:signing in|logging in|login|sign[- ]in)|while (?:signed|logged) in|my (?:orders|account|profile|inbox))\b/i.test(
    brief,
  )
}
