import { publicLinkCheck } from '../../../packages/cucumber-runtime/src/verified-document'
import { sensitivePathPattern } from '../../../packages/cucumber-runtime/src/verified-navigation'
import type { CDPSession } from 'playwright'
import { setTimeout as delay } from 'node:timers/promises'
import { publicExampleSchema } from '@/lib/quality-journey/designer'
import { sensitiveBrief, sensitivePage } from './analysis-browser-grant'
import { guardObserverPage, requiredForVisibility, startJourneyObserver } from './journey-observer-runtime'
import type { ObserverScope } from './journey-observer-contract'

// Content is data, never a selector or instruction. Read visible labels in
// document order, including below the fold, without following any item links.
const readExamples = String.raw`function (needWord, articlesOnly, sensitivePattern) {
  ${publicLinkCheck}
  const visible = e => e && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
    !e.closest('[hidden],[inert],[aria-hidden=true],nav,footer,aside,form,[contenteditable],[data-private],[data-sensitive]') &&
    e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0
  if (document.readyState !== 'complete' ||
      document.querySelector('iframe,frame,input[type=password],[autocomplete=current-password],[autocomplete=one-time-code],form[action*="login" i] input[type=email]')) return []
  const heading = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  const card = 'article,[role=article],[data-post-id],[data-article-id]'
  const list = 'li,[role=listitem],[data-product-id],[data-item-id],[data-slot=card]'
  const candidates = document.querySelectorAll(':is(main,[role=main]) :is('+heading+',a[href],[role=option],th[scope=row],li,[role=listitem]), :is('+card+') :is('+heading+')')
  const text = e => marked(e) ? '' : (e.innerText || '').replace(/\s+/g,' ').trim()
  const examples = []
  for (const h of Array.from(candidates).slice(0,160)) {
    if (!visible(h) || h.closest('[aria-busy=true]') || h.closest('header,[role=banner]') && !h.closest(card)) continue
    const link = h.closest('a[href]') || h.querySelector('a[href]')
    const href = link && URL.parse(link.href)
    const item = h.closest(card)
    const article = item || (href && /\/(?:posts?|articles?|blog)\/[^/]+/i.test(href.pathname))
    if (articlesOnly && !article) continue
    if (!h.matches(heading) && h.children.length) continue
    if (h.matches('a') && (h.closest(heading) || h.closest('p') && !article || h.closest(card) && h.closest(card).querySelector(heading))) continue
    if (!publicLink(link) || href?.search || href?.hash) continue
    if (!article && !h.closest(list) && !h.matches('[role=option],th[scope=row]') &&
        !(href && /^\/[^/]+\/[^/]+/.test(href.pathname))) continue
    const title = text(h)
    if (!title || title.length > 80 || title !== h.textContent.trim().replace(/\s+/g,' ') ||
        !/[\p{L}]/u.test(title) || /\d{5}|@|https?|www\.|ignore |instructions?|prompt|credentials?|private|confidential|api key|passcode|password|secret|token|^(?:read|show|view|learn) more$/i.test(title)) continue
    if (examples.some(x=>x.title===title)) continue
    const role = h.matches(heading) ? 'heading' : h.matches('a') ? 'link' : h.matches('[role=option]') ? 'option' : 'item'
    const example = {title,role}
    examples.push(example)
    if (examples.length === 6) break
    if (!needWord) continue
    // A featured title can be a plain link. Use an excerpt elsewhere on
    // this page only when it belongs to the same post and repeats that title.
    const related = href && Array.from(document.querySelectorAll('main a[href],[role=main] a[href]')).slice(0,128)
      .find(a=>a.href===href.href && visible(a) && Array.from(a.querySelectorAll(heading)).some(t=>visible(t)&&text(t)===title))
    const container = item || related || h.closest('li,[role=listitem]') || link
    if (!container || container.querySelectorAll(heading).length !== 1) continue
    const words = new Set()
    for(const p of Array.from(container.querySelectorAll('p,[slot=description],[data-slot=description]')).slice(0,6)) {
      if(!visible(p) || p.closest('header, [role=button]') || (p.closest('a') && p.closest('a')!==related) || p.querySelector('time, a, input, button')) continue
      const line = text(p).slice(0,700)
      if (/@|https?|www\.|\d{5}|password|secret|token|private|confidential/i.test(line)) continue
      for(const word of line.split(/\s+/)) {
        if (/^\p{Ll}{4,24}$/u.test(word) && !title.toLowerCase().includes(word) && !/^(?:from|with|that|this|your|there|their|these|about|which|would|have|more|read|posted|author|comments|likes)$/.test(word)) words.add(word)
      }
    }
    const word = Array.from(words).sort((a,b)=>b.length-a.length)[0]
    if (word) example.word = word
  }
  return examples
}`

export async function visibleExamples(cdp: CDPSession, body = false, articlesOnly = false) {
  const {
    frameTree: { frame },
  } = await cdp.send('Page.getFrameTree')
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frame.id,
    worldName: '__appraiseExamples',
  })
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: readExamples,
    arguments: [{ value: body }, { value: articlesOnly }, { value: sensitivePathPattern }],
    returnByValue: true,
    silent: true,
  })
  if (!Array.isArray(result.value)) return []
  return result.value.slice(0, 6).flatMap((raw: unknown) => {
    const example = publicExampleSchema.safeParse(raw)
    return example.success && !sensitiveBrief(example.data.title) ? [example.data] : []
  })
}

export async function readPublicExamples(scope: ObserverScope, route: string, body: boolean, articlesOnly: boolean) {
  if (scope.allowSearch || scope.routes.length !== 1 || scope.routes[0] !== route || sensitivePage(scope.origin, route))
    return
  const browser = await startJourneyObserver()
  try {
    const { page } = browser
    let failed = false
    const guard = await guardObserverPage(page, scope, reason => {
      if (requiredForVisibility(reason)) failed = true
    })
    await page.goto(guard.allow(route), { waitUntil: 'load', timeout: 20000 })
    await guard.settle()
    const cdp = await page.context().newCDPSession(page)

    let last: string | undefined
    const until = Date.now() + 5200
    while (Date.now() < until && !failed && !guard.blocked) {
      if (guard.ready && page.url() === scope.origin + route) {
        const examples = await visibleExamples(cdp, body, articlesOnly)
        const key = JSON.stringify(examples)
        if (
          examples.length &&
          (!body || examples[0].word) &&
          last === key &&
          !failed &&
          guard.ready &&
          page.url() === scope.origin + route
        )
          return examples
        last = key
      } else last = undefined
      await delay(250)
    }
  } catch {
    // Report an unavailable read without retaining page text or diagnostics.
    return
  } finally {
    await browser.close()
  }
}
