import type { Page } from 'playwright'

const MAX_OUTLINE_CHARACTERS = 14_000
const QUIET_MS = 600
const SETTLE_MS = 6_000

/** The visible page as short HTML: enough to find things by, without styles, scripts or what people typed. */
function outlineInPage() {
  const kept = [
    'id',
    'name',
    'type',
    'role',
    'href',
    'for',
    'placeholder',
    'title',
    'alt',
    'data-testid',
    'data-test',
    'data-test-id',
    'data-cy',
    'disabled',
    'checked',
    'selected',
  ]
  const skipped = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'PATH'])
  const repeatsShown = 4
  const short = (value: string, length: number) => (value.length > length ? `${value.slice(0, length)}…` : value)
  const shape = (element: Element) => `${element.tagName}.${element.getAttribute('class') ?? ''}`

  const attributes = (element: Element) => {
    const found = [...element.attributes].filter(({ name }) => kept.includes(name) || name.startsWith('aria-'))
    const classes = element.getAttribute('class')?.trim()
    return [
      ...found.map(({ name, value }) => (value ? ` ${name}="${short(value, 120)}"` : ` ${name}`)),
      classes ? ` class="${short(classes, 80)}"` : '',
    ].join('')
  }
  const hidden = (element: Element) =>
    skipped.has(element.tagName) || (element.checkVisibility ? !element.checkVisibility() : false)

  const textLines = (node: Node, depth: number) => {
    const words = node.nodeType === Node.TEXT_NODE ? node.textContent?.replace(/\s+/g, ' ').trim() : ''
    return words ? [' '.repeat(depth) + short(words, 300)] : []
  }
  const children = (element: Element, depth: number): string[] => {
    const seen = new Map<string, number>()
    const lines = [...element.childNodes].flatMap(node => {
      if (!(node instanceof Element)) return textLines(node, depth)
      if (hidden(node)) return []
      const count = (seen.get(shape(node)) ?? 0) + 1
      seen.set(shape(node), count)
      return count > repeatsShown ? [] : outline(node, depth)
    })
    const more = [...seen].filter(([, count]) => count > repeatsShown)
    return [
      ...lines,
      ...more.map(([kind, count]) => `${' '.repeat(depth)}<!-- ${count - repeatsShown} more ${kind} -->`),
    ]
  }
  const outline = (element: Element, depth: number): string[] => {
    const tag = element.tagName.toLowerCase()
    const open = `${' '.repeat(depth)}<${tag}${attributes(element)}>`
    if (tag === 'svg' || tag === 'textarea') return [open]
    const inside = children(element, depth + 1)
    if (!inside.length) return [open]
    if (inside.length === 1 && !inside[0]!.trim().startsWith('<')) return [`${open}${inside[0]!.trim()}</${tag}>`]
    return [open, ...inside]
  }
  return outline(document.body, 0).join('\n')
}

export type ActionPageOutline = { url: string; title: string; page: string; cutShort?: true }

/** What the agent gets to see of a page. */
export async function outlinePage(tab: Page): Promise<ActionPageOutline> {
  const read = () => tab.evaluate(outlineInPage).catch(() => '')
  let page = await read()
  for (const started = Date.now(); Date.now() - started < SETTLE_MS;) {
    await tab.waitForTimeout(QUIET_MS)
    const next = await read()
    const settled = next !== '' && next === page
    page = next
    if (settled) break
  }
  return {
    url: tab.url(),
    title: await tab.title().catch(() => ''),
    page: page.slice(0, MAX_OUTLINE_CHARACTERS),
    ...(page.length > MAX_OUTLINE_CHARACTERS ? { cutShort: true as const } : {}),
  }
}
