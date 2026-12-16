import { readingPath } from './journey-reading-path'
import { randomUUID } from 'node:crypto'
import { chromium, type Browser, type BrowserContext } from 'playwright'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'

type Session = {
  id: string
  browser: Browser
  context: BrowserContext
  ready: boolean
  timer: ReturnType<typeof setTimeout>
}
const host = globalThis as typeof globalThis & { appraiseExploration?: Map<string, Session> }
const sessions = (host.appraiseExploration ??= new Map<string, Session>())
function key(project: string, scope: AnalysisBrowserGrant) {
  return JSON.stringify([project, scope.environmentId, scope.scopeVersion, scope.baseUrl])
}
export function projectSession(project: string, scope: AnalysisBrowserGrant) {
  const session = sessions.get(key(project, scope))
  if (!session?.browser.isConnected()) return
  return { id: session.id, ready: session.ready }
}

// A separate human-controlled window. Never import the user's profile, read
// cookies or store session material in a Journey, database or worker prompt.
export async function manageExplorationSession(
  human: typeof trustedHumanCoordinatorSession,
  project: string,
  scope: AnalysisBrowserGrant,
  action: 'open' | 'approve' | 'disconnect',
  id?: string,
  options?: { startPath?: string; beforeApprove?: () => void },
) {
  if (human !== trustedHumanCoordinatorSession) throw new Error('HUMAN_REQUIRED')
  const k = key(project, scope)
  const current = sessions.get(k)
  if (action === 'open') {
    const target = new URL(options?.startPath ?? scope.baseUrl, scope.baseUrl)
    if (
      target.origin !== new URL(scope.baseUrl).origin ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      !readingPath(target.pathname)
    )
      throw new Error('ACTION_PATH')
    if (current) throw new Error('SESSION_CHANGED')
    const browser = await chromium.launch({ headless: false, timeout: 15000 })
    try {
      const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, permissions: [] })
      const page = await context.newPage()
      await page.goto(target.href, { waitUntil: 'commit', timeout: 20000 })
      if (sessions.has(k) || !browser.isConnected()) throw new Error('SESSION_CHANGED')
      const timer = setTimeout(() => void browser.close().catch(() => {}), 10 * 60 * 1000)
      timer.unref()
      sessions.set(k, { id: randomUUID(), context, browser, ready: false, timer })
      browser.once('disconnected', () => {
        if (sessions.get(k)?.browser === browser) sessions.delete(k)
        clearTimeout(timer)
      })
    } catch {
      await browser.close()
      throw new Error('SESSION_OPEN_FAILED')
    }
  } else {
    if (!current || current.id !== id) throw new Error('SESSION_CHANGED')
    if (action === 'disconnect') {
      sessions.delete(k)
      await current.browser.close()
    } else {
      const pages = current.context.pages()
      if (current.ready || pages.length !== 1 || new URL(pages[0].url()).origin !== new URL(scope.baseUrl).origin)
        throw new Error('RETURN_TO_APP')
      options?.beforeApprove?.()
      await pages[0].close()
      if (current.context.pages().length || sessions.get(k) !== current || !current.browser.isConnected())
        throw new Error('SESSION_CHANGED')
      current.ready = true
      clearTimeout(current.timer)
    }
  }
  return projectSession(project, scope)
}

// Only main documents on the authorized origin use the private cookie jar.
// Never hand that jar to an observed page or to a test or provider.
export function projectDocumentReader(project: string, scope: AnalysisBrowserGrant, path: string) {
  const target = new URL(path, scope.baseUrl)
  return async (url: string) => {
    const session = sessions.get(key(project, scope))
    if (
      !readingPath(path) ||
      !session?.ready ||
      session.id !== scope.sessionId ||
      !session.browser.isConnected() ||
      target.origin !== new URL(scope.baseUrl).origin ||
      target.pathname !== path ||
      target.href !== url ||
      session.context.pages().length
    )
      throw new Error('SESSION_CHANGED')
    return session.context.request.get(url, {
      headers: { accept: 'text/html' },
      timeout: 12000,
      maxRedirects: 0,
      maxRetries: 0,
    })
  }
}
