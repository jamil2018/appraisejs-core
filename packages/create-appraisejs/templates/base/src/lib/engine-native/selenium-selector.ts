import { z } from 'zod'

const prefix = 'selenium-text='
const maxCss = 2000
export const seleniumTextCandidateLimit = 512

/** Recognize only the supported standard CSS grammar. No Playwright selector
 * engines, XPath, arbitrary pseudo classes, escaping or selector translation.
 * The exact validated CSS is sent unchanged to native WebDriver By.css. */
function compoundEnd(css: string, start: number, allowScope: boolean): number {
  let position = start
  const tag = /^(?:[A-Za-z][A-Za-z0-9-]*|\*)/.exec(css.slice(position))
  if (tag) position += tag[0].length
  while (position < css.length) {
    const rest = css.slice(position)
    const atom =
      /^[.#][A-Za-z_][A-Za-z0-9_-]*/.exec(rest) ??
      /^\[[A-Za-z_][A-Za-z0-9_:-]*(?:=(?:[A-Za-z0-9_-]+|"[A-Za-z0-9 _.:/+%-]{0,200}"|'[A-Za-z0-9 _.:/+%-]{0,200}'))?\]/.exec(
        rest,
      ) ??
      /^:nth-(?:of-type|child)\([1-9][0-9]{0,3}\)/.exec(rest)
    if (atom) {
      position += atom[0].length
      continue
    }
    const scope = allowScope ? /^:(?:is|not)\(/.exec(rest) : null
    if (scope) {
      const argsStart = position + scope[0].length
      const end = css.indexOf(')', argsStart)
      if (end < 0) return -1
      const parts = css
        .slice(argsStart, end)
        .split(',')
        .map(part => part.trim())
      if (!parts.length || parts.length > 8 || parts.some(part => !part || compoundEnd(part, 0, false) !== part.length))
        return -1
      position = end + 1
      continue
    }
    break
  }
  return position === start ? -1 : position
}
function qualifiedCss(css: string) {
  if (!css || css.length > maxCss || css !== css.trim() || /[\u0000-\u001f\u007f]/.test(css)) return false
  let position = 0,
    groups = 1,
    segments = 0
  while (position < css.length) {
    if (++segments > 16) return false
    const end = compoundEnd(css, position, true)
    if (end < 0) return false
    position = end
    let spaces = 0
    while (css[position] === ' ') {
      spaces++
      position++
    }
    if (position === css.length) return spaces === 0
    if (css[position] === ',') {
      if (++groups > 8) return false
      segments = 0
      position++
      while (css[position] === ' ') position++
      if (position === css.length) return false
    } else if (css[position] === '>') {
      position++
      while (css[position] === ' ') position++
      if (position === css.length) return false
    } else if (!spaces) return false
  }
  return false
}

export type SeleniumNativeLocator = { kind: 'css'; css: string } | { kind: 'rendered-text'; expected: string }
export function parseSeleniumNativeLocator(value: string): SeleniumNativeLocator | undefined {
  if (value.length > maxCss) return
  if (value.startsWith(prefix)) {
    const raw = value.slice(prefix.length)
    try {
      const expected = JSON.parse(raw)
      if (
        typeof expected !== 'string' ||
        !expected ||
        expected.length > 256 ||
        expected !== expected.trim() ||
        /[\u0000-\u001f\u007f]/.test(expected) ||
        JSON.stringify(expected) !== raw
      )
        return
      return { kind: 'rendered-text', expected }
    } catch {
      return
    }
  }
  const css = value.startsWith('css=') ? value.slice(4) : value
  if (qualifiedCss(css)) return { kind: 'css', css }
}
export const seleniumStockSelector = z
  .string()
  .refine(value => !!parseSeleniumNativeLocator(value), 'Unsupported or non-native reviewed Selenium selector')

/** Native exact rendered text is an explicit Selenium locator dialect. It does
 * not translate Playwright's text-is/role/text selectors. WebDriver owns text
 * and displayedness semantics; no injected browser JS or fuzzy text matching. */
export const seleniumSelectorSource = `
async function findNativeElements(driver,selector) {
  if(!selector.startsWith('selenium-text='))return driver.findElements(By.css(selector.replace(/^css=/,'')))
  const expected=JSON.parse(selector.slice('selenium-text='.length))
  if(typeof expected!=='string'||!expected||expected.length>256)throw new Error('Invalid reviewed native rendered-text selector')
  const candidates=await driver.findElements(By.css('body *'))
  if(candidates.length>512)throw new Error('Native rendered-text selector candidate bound exceeded; use a reviewed CSS locator')
  const matching=[]
  for(let offset=0;offset<candidates.length;offset+=8){
    const rows=await Promise.all(candidates.slice(offset,offset+8).map(async element=>(
      await element.getText()===expected && await element.isDisplayed()?element:null
    )))
    matching.push(...rows.filter(Boolean))
    if(matching.length>64)throw new Error('Too many exact native rendered-text matches')
  }
  if(matching.length<=1)return matching
  const ids=new Set(await Promise.all(matching.map(element=>element.getId())))
  const smallest=[]
  for(const element of matching){
    const descendants=await element.findElements(By.css('*'))
    const descendantIds=await Promise.all(descendants.map(child=>child.getId()))
    if(!descendantIds.some(id=>ids.has(id)))smallest.push(element)
  }
  return smallest
}
`
