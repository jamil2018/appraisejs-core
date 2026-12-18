import { createHash } from 'node:crypto'
import type { CDPSession } from 'playwright'
import { z } from 'zod'
import { publicLinkCheck } from './verified-document.ts'
import { sensitivePathPattern } from './verified-navigation.ts'

const publicText = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[\p{L}\p{N} .,!?_'’()–-]+$/u)
  .refine(text => !/\d{6}|[\w-]{32}|password|secret|bearer|token/i.test(text))
const publicExample = z.string().trim().pipe(publicText)
const publicExampleSchema = z
  .object({
    role: z.enum(['heading', 'link', 'option', 'item']),
    title: publicExample.refine(value => value.length <= 80),
    word: publicExample.refine(value => /^\p{L}{4,24}$/u.test(value)).optional(),
  })
  .strict()
export type PublicExample = z.infer<typeof publicExampleSchema>

function sensitiveBrief(objective: string) {
  return /\b(?:personal (?:data|details|information)|(?:credit|debit) card|medical (?:history|records?)|bank (?:account|statement)|private (?:messages?|data|profile)|billing (?:details|information)|order history|social security|tax returns?|passwords?|api keys?|access tokens?|payroll|my (?:account|profile|orders|messages))\b/i.test(
    objective,
  )
}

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
  return readSample(cdp, await exampleWorld(cdp), body, articlesOnly)
}
async function exampleWorld(cdp: CDPSession) {
  const {
    frameTree: { frame },
  } = await cdp.send('Page.getFrameTree')
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frame.id,
    worldName: '__appraiseExamples',
  })
  return executionContextId
}
async function readSample(cdp: CDPSession, executionContextId: number, body: boolean, articlesOnly: boolean) {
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

function absentCandidates(examples: PublicExample[]) {
  const terms: string[] = []
  const observed = examples.flatMap(({ title, word }) => [title.toLowerCase(), word?.toLowerCase() ?? ''])
  for (let attempt = 0; attempt < 8; attempt++) {
    const hash = createHash('sha256')
      .update(JSON.stringify([observed, attempt]))
      .digest()
    const term = Array.from(hash.subarray(0, 16), byte => String.fromCharCode(97 + (byte % 26))).join('')
    if (observed.every(value => !value.includes(term))) terms.push(term)
  }
  return terms
}

// Fixture seed only. Browser reads must also exclude collisions outside the sample.
export function absentTerm(examples: PublicExample[]) {
  return absentCandidates(examples)[0]
}

// Check all rendered public text, including article bodies beyond the title
// sampler. Only an index leaves the isolated world, never the page text.
const findAbsent = String.raw`function (terms) {
  if (!document.body || document.readyState !== 'complete' ||
      document.querySelector('iframe,frame,input[type=password],[autocomplete=current-password],[autocomplete=one-time-code],form[action*="login" i] input[type=email]')) return -1
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
  const parts=[]
  for(let n=walker.nextNode();n;n=walker.nextNode()){
    const parent=n.parentElement
    if(!parent || !n.data.trim() || parent.closest('script,style,noscript,template,textarea,select,[hidden],[inert],[aria-hidden=true],[contenteditable],[data-private],[data-sensitive]'))continue
    if (!parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && getComputedStyle(parent).display!=='contents') continue
    parts.push(n.data)
  }
  // A title or body word may be split over several inline elements.
  const text=parts.join('').normalize('NFKC').toLowerCase().replace(/\s+/g,'')
  return terms.findIndex(term=>!text.includes(term))
}`

export async function visibleSearchSample(cdp: CDPSession, body: boolean, articlesOnly: boolean, negative: boolean) {
  const executionContextId = await exampleWorld(cdp)
  const examples = await readSample(cdp, executionContextId, body, articlesOnly)
  if (!negative || !examples.length) return { examples, absent: undefined }
  const terms = absentCandidates(examples)
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: findAbsent,
    arguments: [{ value: terms }],
    returnByValue: true,
    silent: true,
  })
  const index = result.value
  return {
    examples,
    absent:
      typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < terms.length
        ? terms[index]
        : undefined,
  }
}

export { deriveTerm, type SearchVariant } from './search-terms.ts'
