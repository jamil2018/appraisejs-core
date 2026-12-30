import type { CDPSession } from 'playwright'
import { redactSecrets } from '../conversation/shared-project-data'

const maximumText = 6_000

// Reads what a visitor sees, without field values or anything the site marks as private.
const readText = String.raw`function () {
  const lines = e => (e.innerText || '').split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (!document.body) return { headings: [], text: [] }
  const hidden = new Set(Array.from(document.querySelectorAll('[data-private],[data-sensitive],[contenteditable],textarea')).slice(0, 200).flatMap(lines))
  const shown = list => list.filter(line => !hidden.has(line))
  return {
    headings: shown(Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]')).slice(0, 200)
      .filter(e => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).flatMap(lines)).slice(0, 200),
    text: shown(lines(document.body)).slice(0, 800),
  }
}`

function shareable(lines: unknown, count: number, size: number) {
  if (!Array.isArray(lines)) return []
  const kept = new Set<string>()
  for (const line of lines) {
    if (typeof line !== 'string') continue
    // A long unbroken code is a key or an identifier, never wording that a test would check.
    const text = redactSecrets(line.slice(0, 300))
      .replace(/(?=[\w-]*\d)[\w-]{32,}/g, '[REDACTED]')
      .slice(0, 300)
    if (kept.has(text)) continue
    size -= text.length
    if (size < 0 || kept.size >= count) break
    kept.add(text)
  }
  return [...kept]
}

/** The visible wording of a signed-out page, without anything that looks like a password or token. */
export async function visibleText(cdp: CDPSession) {
  const { frameTree } = await cdp.send('Page.getFrameTree')
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: '__appraiseText',
  })
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: readText,
    returnByValue: true,
    silent: true,
  })
  return {
    headings: shareable(result.value?.headings, 40, maximumText / 3),
    text: shareable(result.value?.text, 160, maximumText),
  }
}
