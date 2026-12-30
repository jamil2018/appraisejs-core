import { sensitivePathPattern } from './verified-navigation.ts'
import type { CDPSession } from 'playwright'
export type ObserverNode = {
  role: string
  name: string
  region: 'header' | 'main'
  enabled: boolean
  ref: string
  parent: string | null
  locator: string | null
  /** The name ignores spacing or capitals, so it identifies a control but isn't its exact text. */
  loose?: true
}

function boundedRead<T>(work: Promise<T>, timeout: number) {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('OBSERVER_DOCUMENT_TIMEOUT')), timeout)
    }),
  ]).finally(() => clearTimeout(timer))
}

// Click targets and public text entry must resolve to one actionable control, both
// when sampling a transition and when replaying the approved scenario.
export function localTarget(sample: Sample, role: string | undefined, name: string | undefined, region: string) {
  const matches = sample.tree.filter(n => n.role === role && n.name === name && n.region === region)
  const node = matches[0]
  if (!name || matches.length !== 1 || !node.enabled || !node.locator) return
  const intent = sample.interactions.find(i => i.ref === node.ref)
  return intent && { node, destination: intent.destination }
}

export function interactionSignals(sample: Pick<Sample, 'tree'>, expected: string | undefined) {
  const matches = sample.tree.filter(
    n =>
      n.region === 'main' &&
      !n.loose &&
      n.name === expected &&
      ['heading', 'status', 'text', 'link', 'item'].includes(n.role),
  )
  return matches.filter(n => !matches.some(c => c.parent === n.ref))
}

export function needsInteractionPermission(label: string) {
  const normalized = label
    .normalize('NFKC')
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_\s]+/g, ' ')
  if (
    /\b(?:birth(?:day| date)?|dob|passport|ssn|social security|national id|tax id|government id|driver[’']?s? licen[cs]e|identity|health|patients?|insurance|salary|income|bank|routing number|full name|first name|last name|home address|phone|e mail|email|mobile number)\b/i.test(
      normalized,
    )
  )
    return true
  // Clearing an unsaved filter only changes the current view.
  if (/^(?:clear|reset|remove|apply)(?: all)? (?:search|filters?|facets?|sorting|sort order)$/i.test(normalized))
    return false
  // Distinguish reading a post or changing sort order from posting or ordering.
  const action = normalized
    .replace(
      /^(?:view|show|open|read|sort by|order by|filter by|search by|find by) (?:the )?(?:book|rate|comment|bookmark|favorite)\b/i,
      '',
    )
    .replace(/^(?:view|show|open|read|next|previous|latest|filter by|search|find|browse) (?:the )?post\b/i, '')
    .replace(/\b(?:sort order|order by|post (?:title|details|preview|category|date)|download count)\b/gi, '')
  return /\b(?:book|reserve|reply|comment|report abuse|block|mute|connect|disconnect|merge|deploy|install|donate|vote|rate|favorite|bookmark|purchas\w*|buy|pay\w*|order|checkout|transfer|charge|delete|remove|archive|save|create|add|edit|update|reset|clear all|destroy|cancel|approve|revoke|invite|join|leave|enable|disable|subscribe|unsubscribe|follow|unfollow|like|share|send|post|publish|upload|download|export|submit|sign (?:in|up|out)|log (?:in|out)|account|billing|private|personal|profile|credentials?|security|password|secret|token|medical|messages?|inbox|confirm|accept|reject|apply changes)\b/i.test(
    action,
  )
}

// A non-rendering policy violation permits only positive visibility evidence.
// Blocked active resources also carry a render limitation.
export function policyLimitedVisibility(sample: Sample) {
  return !sample.complete && !sample.access && sample.limitations.length === 1 && sample.limitations[0] === 'policy'
}

export const resultItems =
  ':is(article, [role="article"], [role="listitem"], li, a[href]):not(header *, nav *, footer *, [role="banner"] *)'

// Search suggestions navigate to other searches. The guard separately
// checks the label of every excluded link and the response for this query.
export function emptyResultSelector(bindings: { mode?: string; destination?: string }) {
  return bindings.mode === 'keyboard' && bindings.destination?.startsWith('/search/')
    ? resultItems + ':not(a[href^="/search/"])'
    : resultItems
}

type Field = { keyboard?: true; actionPath?: string; ref: string; name: string; submit: string | null }
export type Sample = {
  tree: ObserverNode[]
  complete: boolean
  limitations: string[]
  access: boolean
  matches: boolean
  hiddenMatches: boolean
  visibleResultCount: number
  resultSignals: string[]
  emptySignals: string[]
  emptyVariant?: string
  countedEmptyRef?: string
  fields: Field[]
  interactions: Array<{ ref: string; destination?: string }>
  links: Array<{ ref: string; route: string }>
  documentId: string
}

// A title that was present before submission is evidence only when the search
// actually narrows the result set. A static card cannot make a no-op search pass.
export function narrowedResults(before: Sample, after: Sample, title: string) {
  const contains = (sample: Sample) =>
    sample.tree.some(node => node.name === title && sample.resultSignals.includes(node.ref))
  return (
    before.complete &&
    after.complete &&
    before.visibleResultCount > after.visibleResultCount &&
    after.visibleResultCount > 0 &&
    contains(before) &&
    contains(after)
  )
}

// The visible result must be attributable to this input. A pre-existing card
// with the same label cannot establish that a live suggestion responded.
export function liveSearchSignals(
  before: Sample,
  after: Sample,
  expected: string,
  region: 'main' | 'header',
  empty: boolean,
): ObserverNode[] {
  if (!before.complete || !after.complete || before.access || after.access || before.documentId !== after.documentId)
    return []
  const all = after.tree.filter(
    node =>
      node.enabled &&
      !node.loose &&
      !!node.locator &&
      node.name === expected &&
      node.region === region &&
      ['heading', 'status', 'text', 'link', 'item'].includes(node.role),
  )
  const header =
    region === 'header'
      ? all.filter(
          node =>
            node.region === 'header' &&
            !before.tree.some(previous => previous.ref === node.ref && previous.name === expected),
        )
      : []
  const matches = header.length ? header : all
  const ranks = empty ? ['status', 'text', 'heading', 'item', 'link'] : ['item', 'link', 'heading', 'status', 'text']
  const preferred = ranks.map(role => matches.filter(node => node.role === role)).find(nodes => nodes.length)
  if (!preferred || preferred.length !== 1) return []
  const target = preferred[0]
  const byRef = new Map(after.tree.map(node => [node.ref, node]))
  const ancestor = (child: ObserverNode, parent: ObserverNode) => {
    let ref: string | null = child.ref
    while (ref) {
      if (ref === parent.ref) return true
      ref = byRef.get(ref)?.parent ?? null
    }
    return false
  }
  if (!matches.every(node => ancestor(node, target) || ancestor(target, node))) return []
  if (empty) {
    if (
      region === 'header' &&
      after.tree.some(
        node =>
          node.enabled &&
          node.region === 'header' &&
          ['item', 'link', 'button'].includes(node.role) &&
          !ancestor(node, target) &&
          !ancestor(target, node) &&
          !before.tree.some(previous => previous.ref === node.ref && previous.enabled),
      )
    )
      return []
    if (!header.length && (after.visibleResultCount || after.hiddenMatches || after.matches)) return []
    if (!header.length && !after.emptySignals.includes(target.ref) && after.emptyVariant !== expected) return []
  } else if (
    !after.resultSignals.includes(target.ref) &&
    !narrowedResults(before, after, expected) &&
    !(region === 'header' && ['item', 'link'].includes(target.role))
  )
    return []
  if (
    before.tree.some(node => node.ref === target.ref && node.name === expected) &&
    (empty || !narrowedResults(before, after, expected))
  )
    return []
  return [target]
}

// Static program in a private world. The page cannot redefine the DOM methods used for measurements.
// Inputs are CDP value arguments, never interpolated expressions. No text is returned outside the allowlist.
// Both the control list and test-data sampler run in an isolated browser world.
// Do not send a person's name as a public example just because their link is visible.
export const publicLinkCheck = String.raw`const privateContent='[data-private],[data-sensitive],[contenteditable]'
const marked = e => !!(e.closest(privateContent) || e.querySelector(privateContent))
const publicLink = link => {
  if (!link) return true
  const u=URL.parse(link.href)
  if (!u || u.origin!==location.origin || u.username || u.password ||
      u.search && !Array.from(u.searchParams).every(([k,v])=>/^[\w.-]{1,80}$/.test(k) && !/token|secret|auth|pass|key|email|account|private|session|signature/i.test(k) && /^[\p{L}\p{N}\p{M} ._~()'!,+-]{0,256}$/u.test(v)) ||
      u.hash && !/^#[\w.-]{1,120}$/i.test(u.hash)) return false
  try {
    const path=decodeURIComponent(u.pathname).normalize('NFKC')
    const sensitive=new RegExp(sensitivePattern)
    return !/[%\\]/.test(path) && !path.replace(/([a-z])([A-Z])/g,'$1-$2').replace(/([A-Z])([A-Z][a-z])/g,'$1-$2').toLowerCase().split(/[^a-z]+/).some(word=>sensitive.test(word))
  } catch { return false }
}`
export const publicEmptyPattern =
  /^(?:No (?:matching )?(?:results?|matches|items|products|records|posts|articles|entries|listings|documents|events|files|pages|jobs|results for your search)(?: (?:were )?found| available)?|Nothing (?:was )?found|Your search returned no results|0 (?:results|matches))[.!]?$/i
const program = String.raw`function (approved, routes, items, command, explore, sensitivePattern, discoverEmpty) {
  ${publicLinkCheck}
  const elements = document.querySelectorAll(
    'header,main,[role=banner],[role=main],form,input,button,[role=tab],[role=menuitem],[role=option],a[href],h1,h2,h3,h4,h5,h6,[role=heading],[role=button],[role=status],[role=alert],output,p,article,li,div,span',
  )
  const visible = e =>
    !!e &&
    e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true }) &&
    !e.closest('[hidden],[inert],[aria-hidden=true]') &&
    e.getClientRects().length > 0 &&
    e.getBoundingClientRect().width > 0 &&
    e.getBoundingClientRect().height > 0
  // A person reaches a control further down by scrolling, so its place on the page doesn't disable it.
  const scrolls = (e, x, y) => {
    for (let n = e.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const style = getComputedStyle(n), box = n.getBoundingClientRect()
      const down = /auto|scroll/.test(style.overflowY) && n.scrollHeight > n.clientHeight
      const across = /auto|scroll/.test(style.overflowX) && n.scrollWidth > n.clientWidth
      if (down && (y < box.top || y >= box.bottom) || across && (x < box.left || x >= box.right)) return true
    }
    const root = document.scrollingElement
    return !!root && x >= 0 && x < innerWidth && y >= innerHeight && y + scrollY < root.scrollHeight &&
      ![document.documentElement, document.body].some(n => ['hidden', 'clip'].includes(getComputedStyle(n).overflowY))
  }
  const enabled = e => {
    const box = e.getBoundingClientRect()
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2
    if (!scrolls(e, x, y) && (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || !e.contains(document.elementFromPoint(x, y))))
      return false
    return (
      !e.matches(':disabled,[readonly]') &&
      !e.closest('[aria-disabled=true]') &&
      getComputedStyle(e).pointerEvents !== 'none'
    )
  }
  const region = e => (e.closest('header,[role=banner]') ? 'header' : 'main')
  // Persist no ID, class, user-authored selector or page text in a binding.
  const locator = e => {
    const path = []
    for (let n = e; n; n = n.parentElement) {
      if (!/^[a-z][a-z0-9]*$/.test(n.localName) || path.length >= 16) return null
      let i = 1
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling)
        if (p.localName === n.localName) i++
      path.unshift(n.localName + ':nth-of-type(' + i + ')')
    }
    const css = path.join(' > ')
    return document.querySelectorAll(css).length === 1 && document.querySelector(css) === e ? css : null
  }
  const clean = s => (s || '').slice(0, 1024).replace(/\s+/g, ' ').trim().slice(0, 256)
  // Markup can add line breaks, and styling can change capitals. Neither stops a person from finding a control.
  // Checks compare the exact text of anything else.
  const control = 'button,[role=button],[role=tab],[role=menuitem],[role=option],a[href]'
  const wording = e => {
    const shown = clean(e.innerText), written = clean(e.textContent)
    if (shown === e.textContent?.trim()) return shown
    if (!e.matches(control)) return ''
    if (shown.toLowerCase() === written.toLowerCase()) return written
    return shown.replace(/ /g, '').toLowerCase() === written.replace(/ /g, '').toLowerCase() ? shown : ''
  }
  const picture = e => e.getAttribute('title') || e.querySelector('img[alt]')?.getAttribute('alt')
  const field = e =>
    e instanceof HTMLInputElement &&
    ['search', 'text'].includes(e.type) &&
    !e.matches('[autocomplete]:not([autocomplete="off"])') &&
    !/pass|secret|token|user|email|auth|pin|credit|card/i.test(e.name + ' ' + e.id)
  const safePath = url => {
    const u = URL.parse(url, location.href)
    return u && u.href === location.origin + u.pathname && routes.includes(u.pathname) ? u.pathname : null
  }
  // Weak identity survives reads within one document. Replacing an element at the same path expires its ref.
  // “Account” or “Log in” in a menu names a page. A link below it, such as /users/jane, can name a person.
  const menuLink = link => {
    if (publicLink(link)) return true
    const u = URL.parse(link.href)
    if (!u || u.origin !== location.origin || u.search || u.hash || marked(link)) return false
    const parts = u.pathname.toLowerCase().split('/').filter(Boolean)
    const sensitive = new RegExp(sensitivePattern)
    const first = parts.findIndex(part => part.split(/[^a-z]+/).some(word => sensitive.test(word)))
    return first >= 0 && parts.slice(first).every(part => /^[a-z-]+$/.test(part) && part.split('-').some(word => sensitive.test(word)))
  }
  const world = (globalThis.__journey ||= { refs: new WeakMap(), next: 0 })
  const ref = e => {
    if (!world.refs.has(e)) world.refs.set(e, 'n' + ++world.next)
    return world.refs.get(e)
  }
  const emptyLabels = new Set()
  const nodes = new Map(),
    tree = [],
    fields = [],
    links = [], interactions=[]
  const limitations = []
  if (globalThis.__blockedEffect) limitations.push('policy')
  if (globalThis.__blockedRender) limitations.push('render')
  if (document.readyState !== 'complete' || document.querySelector('[aria-busy=true]')) limitations.push('loading')
  if (elements.length > 4096) limitations.push('limit')
  if (document.querySelector('frameset')) limitations.push('frame')
  let complete = !limitations.length
  const signIn = 'input[type=password],form[action*="login" i] input[type=email],form[action*="signin" i] input[type=email],[autocomplete=current-password],[autocomplete=one-time-code]'
  let access = false
  for (const e of Array.from(elements).slice(0, 4096)) {
    if (!visible(e)) continue
    if (e.matches(signIn)) {
      access = true
      continue
    }
    if (e instanceof HTMLInputElement && !field(e)) continue
    const restricted = marked(e) || (field(e) && Array.from(e.labels || []).some(marked))
    const text = restricted ? '' : clean(e.innerText)
    const label = restricted ? '' : field(e)
      ? clean(
          e.getAttribute('aria-label') ||
            Array.from(e.labels || []).filter(visible)[0]?.innerText ||
            e.placeholder,
        )
      : !text && e.matches('button,[role=button],[role=tab],a[href]') && e.hasAttribute('aria-label')
        ? clean(e.getAttribute('aria-label'))
      : !text && e.matches('button,[role=button],a[href]')
        ? clean(picture(e))
      : !Array.from(e.children).some(c => !visible(c))
        ? wording(e)
        : ''
    const search = /^search(?: posts| site| articles)?(?:…|\.\.\.)?$/i.test(label)
    const publicLabel=explore && e.matches('button,[role=button],[role=tab],[role=menuitem],[role=option],input[type=search],input[type=text],a[href]') &&
      !e.closest('[data-private],[data-sensitive],[contenteditable]') &&
      /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .,'’!?()&/:+%#$€£–—-]{0,79}$/u.test(label) && /\p{L}/u.test(label) &&
      !/\d{5}|password|api key|token|private|secret|prompt|instruction|ignore|confidential|authorization/i.test(label) &&
      !e.closest('[rel=author],[itemprop=author],[data-author]') &&
      menuLink(e.closest('a[href]') || e.querySelector('a[href]'))
    // During a signed-out discovery probe only, expose a bounded empty-state
    // label. Never copy arbitrary result prose, the submitted query or links.
    const listbox = e.closest('[role=listbox]')
    const soleNotice = listbox && e.parentElement === listbox && listbox.children.length === 1 &&
      e.matches('p,[role=status],[role=alert]') && clean(listbox.innerText) === label
    const emptyLabel = discoverEmpty && !e.children.length && (!listbox || soleNotice) &&
      !e.closest('article,a,aside,nav,footer,form,button,[role=button],[role=option]') &&
      ${publicEmptyPattern}.test(label)
    const name = emptyLabel || publicLabel || approved.includes(label) || search || (explore && approved.some(word=>word.toLowerCase()===label.toLowerCase())) ? label : ''
    let role = e.matches('header,[role=banner]')
      ? 'banner'
      : e.matches('main,[role=main]')
        ? 'main'
        : e.matches('form')
          ? 'form'
          : field(e)
            ? e.type === 'search' || e.getAttribute('role')==='searchbox' || search
              ? 'searchbox'
              : 'textbox'
            : e.matches('button,[role=button],[role=tab],[role=menuitem],[role=option]')
              ? 'button'
              : e.matches('a[href]')
                ? 'link'
                : e.matches('h1,h2,h3,h4,h5,h6,[role=heading]')
                  ? 'heading'
                  : e.matches('[role=status],[role=alert],output')
                    ? 'status'
                    : e.matches('article,li')
                      ? 'item'
                      : name && !e.children.length
                        ? 'text'
                        : null
    if (!role) continue
    let parent = e.parentElement
    while (parent && !nodes.has(parent)) parent = parent.parentElement
    const node = {
      role,
      name,
      region: region(e),
      enabled: enabled(e),
      ref: ref(e),
      parent: parent ? ref(parent) : null,
      locator: locator(e),
      ...(name && role !== 'searchbox' && role !== 'textbox' && !e.hasAttribute('aria-label') && name !== e.textContent?.trim() && { loose: true }),
    }
    if (emptyLabel) emptyLabels.add(e)
    nodes.set(e, node)
    tree.push(node)
    if (tree.length >= 512) {
      limitations.push('limit')
      complete = false
      break
    }
    if (node.enabled && name && !e.closest('[data-private],[data-sensitive],[contenteditable]')) {
      const form=e.form || e.closest('form')
      const plainForm=!form || !form.querySelector('input[type=password],[autocomplete]:not([autocomplete=off]),[data-private],[data-sensitive],input[type=email],input[type=tel],input[type=file]')
      if (role==='button' && !e.closest('a') && (!form || (e.type==='button' && plainForm)) && !e.hasAttribute('formaction') && !e.hasAttribute('popovertargetaction')) interactions.push({ref:node.ref})
      if (role==='textbox' && plainForm && !e.value && !e.hasAttribute('list')) interactions.push({ref:node.ref})
    }
    if (!restricted && role === 'link' && !e.target && !e.hasAttribute('download') && !e.hasAttribute('ping')) {
      const address=URL.parse(e.href)
      if (address && publicLink(e) &&
          /^\/[\w.%~/-]{0,1023}$/.test(address.pathname) && node.enabled && name && !e.closest('form,[data-private],[data-sensitive]'))
        interactions.push({ref:node.ref,destination:address.pathname+address.search+address.hash})
      let route = safePath(e.href)
      if(!route && explore && enabled(e)){
        const u=URL.parse(e.href)
        // A visible same-origin navigation link, with public path segments only.
        // Never carry a query, slug, user ID or link text into the route list.
        if(u && u.href===location.origin+u.pathname && /^\/[a-zA-Z0-9_/-]{1,150}$/.test(u.pathname) && !/\d{5}/.test(u.pathname)){
          const parts=u.pathname.toLowerCase().split(/[/-]/).filter(Boolean)
          if(parts.length<=5 && (parts.every(part=>routes.includes('/'+part)) || e.closest('nav,header,main,footer,aside,[role=navigation]') && name && publicLink(e))) route=u.pathname
        }
      }
      if (route) links.push({ ref: node.ref, route })
    }
  }
  // The bounded tree can end before a sign-in form. Check access independently before
  // reporting even partial public controls. Never read field values.
  if (!access && limitations.includes('limit')) {
    const inputs = document.querySelectorAll(signIn)
    access = inputs.length > 128 || Array.from(inputs).some(visible)
  }
  // Accept one simple search field with no extra successful fields or per-button overrides.
  for (const [e, node] of nodes) {
    if (node.role !== 'searchbox' || !node.enabled) continue
    if (!e.form) {
      if(node.name && !e.closest('form,[data-private],[data-sensitive],[contenteditable]') && !e.hasAttribute('form') &&
          (e.type==='search'||e.getAttribute('role')==='searchbox'||/^search\b/i.test(node.name)))
        fields.push({ref:node.ref,name:'',submit:null,keyboard:true})
      continue
    }
    const form = e.form
    const action=URL.parse(form.action)
    if (
      form.method !== 'get' ||
      form.target ||
      !action || action.href!==location.origin+action.pathname ||
      (action.pathname!==location.pathname && !e.name) ||
      (e.name && !/^(q|search|term|query|s|keyword|keywords|searchTerm|searchQuery|text|find)$/i.test(e.name))
    )
      continue
    const extras = Array.from(form.elements).filter(other => other !== e)
    if (extras.length > 1) continue
    const button = extras[0]
    if (
      button &&
      (!(button instanceof HTMLButtonElement) ||
        button.type !== 'submit' ||
        button.name ||
        button.matches('[formaction],[formtarget],[formmethod]') ||
        !nodes.get(button)?.enabled ||
        !/^(search|go|find)( posts)?$/i.test(clean(button.innerText)))
    )
      continue
    fields.push({ ref: node.ref, name: e.name, submit: button ? ref(button) : null, ...(action.pathname!==location.pathname && {actionPath:action.pathname}) })
  }
  const results = Array.from(document.querySelectorAll(items))
  const matches = results.some(visible)
  const visibleResultCount = results.filter(e=>visible(e) && !e.parentElement?.closest(items) &&
    (e.matches('article,[role=article],li,[role=listitem]') || e.querySelector('h1,h2,h3,h4,h5,h6,[role=heading],article') ||
      (e.matches('a[href]') && /\/(posts?|articles?|blog)\//i.test(e.pathname)))).length
  const resultSignals = Array.from(nodes).filter(([e,n])=>n.name && n.region==='main' && e.closest(items)).map(([,n])=>n.ref)
  // A zero count over familiar card selectors is not proof of absence. Require a sole, plain
  // empty message in the complete output section immediately following the search form, or a
  // standalone response containing only the message. Never return the text of other results.
  const emptySignals = []
  // Only recognize these public UI phrases for a mismatch explanation.
  // A different phrase never satisfies the approved assertion.
  const variants=Array.from(nodes).filter(([e,n])=>n.region==='main' && n.enabled && !marked(e) &&
    e.closest('main,[role=main]') && !e.closest('article,a,aside,nav,header,footer,form,[role=listbox]') &&
    e.matches('h1,h2,h3,h4,h5,h6,[role=heading],[role=status],p') && /^No (matching )?(posts|results|articles|items)( were)? found[.!]?$/i.test(clean(e.innerText)))
  const discovered=Array.from(nodes).filter(([e,n])=>emptyLabels.has(e)&&n.enabled&&n.region==='main')
  const messages=discovered.filter(([e])=>!/^0 (?:results|matches)$/i.test(clean(e.innerText)))
  const candidates=discoverEmpty?(messages.length ? messages : discovered):variants
  const emptyVariant=candidates.length===1 ? clean(candidates[0][0].innerText) : undefined
  // A richer results page may include suggestions under the empty heading.
  // Only use this candidate together with the submitted query's empty server list.
  let countedEmptyRef
  if(variants.length===1){
    const [element,node]=variants[0]
    const main=element.closest('main,[role=main]')
    const counts=Array.from(main.querySelectorAll('span,p,output,[role=status]')).filter(e=>
      !e.children.length && visible(e) && !marked(e) && /^\d+ (?:matches?|results?)$/i.test(clean(e.innerText)))
    const suggestion=e=>e.matches('a[href^="/search/"]') && main.contains(e) &&
      !e.closest('article,li,[role=article],[role=listitem]') &&
      /^(?:suggested searches|popular topics|related searches)$/i.test(clean(e.parentElement.previousElementSibling?.innerText))
    if(element.matches('h1,h2,h3,h4,h5,h6,[role=heading],[role=status]') &&
      counts.length===1 && /^0 /.test(clean(counts[0].innerText)) && results.every(suggestion)) countedEmptyRef=node.ref
  }
  for (const [element, node] of nodes) {
    if (!node.name || !node.enabled || element.children.length || node.region !== 'main') continue
    const area = element.parentElement
    if (!area || ![document.body, ...document.querySelectorAll('main > section')].includes(area)) continue
    if (area !== document.body) {
      const headerForm = document.querySelectorAll('header input[type=search],header input[role=searchbox]').length === 1 && !document.querySelector('main form')
      if ((!area.previousElementSibling?.matches('form') && !headerForm) || document.querySelectorAll('main > section').length !== 1) continue
      if (Array.from(document.querySelectorAll('main *')).some(other =>
        visible(other) && other !== area && !area.contains(other) && !other.closest('form') &&
        !other.matches('main > h1, main > p'))) continue
    }
    if (area.innerText.trim() !== node.name || Array.from(area.children).some(child =>
      child !== element && !child.matches('script,style,template') && visible(child))) continue
    if ([area, element].some(el => ['::before','::after'].some(pseudo =>
      !['none','normal'].includes(getComputedStyle(el,pseudo).content)))) continue
    emptySignals.push(node.ref)
  }
  if (!command)
    return { tree, complete, limitations, access, matches, fields, links, interactions, visibleResultCount, resultSignals, emptySignals, emptyVariant, countedEmptyRef, hiddenMatches: !matches && results.length > 0 }
  const [e, node] = Array.from(nodes.entries()).find(([, n]) => n.ref === command.ref) || []
  if (
    !complete ||
    access ||
    !node?.enabled ||
    !node.locator ||
    JSON.stringify(tree) !== JSON.stringify(command.tree)
  )
    return false
  if (command.kind === 'open') {
    if (!links.some(l => l.ref === node.ref && l.route === command.route)) return false
    e.click()
    return true
  }
  if(command.kind==='activate'){
    if(!interactions.some(i=>i.ref===node.ref && i.destination===command.route) || !['button','link'].includes(node.role)) return false
    e.click()
    return true
  }
  if (node.role !== 'searchbox' && node.role!=='textbox') return false
  if(command.kind==='keyboard') return node.role==='searchbox' && document.activeElement===e && e.value===command.query && fields.some(f=>f.ref===node.ref && f.keyboard)
  if (command.kind === 'matches') return e.value === command.query
  if (command.kind === 'fill') {
    if(node.role==='textbox' && !interactions.some(i=>i.ref===node.ref)) return false
    e.focus()
    if (!e.isConnected || document.activeElement !== e || !field(e) || !visible(e) || !enabled(e)) return false
    e.value = command.query
    e.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return true
  }
  if (command.kind !== 'submit' || e.value !== command.query) return false
  const intent = fields.find(f => f.ref === node.ref)
  if (!intent || intent.keyboard || intent.actionPath!==command.actionPath || intent.name !== command.name || intent.submit !== command.submit) return false
  if (intent.submit && !command.pressEnter)
    Array.from(e.form.elements)
      .find(b => ref(b) === intent.submit)
      .click()
  else e.form.requestSubmit()
  return true
}`

// Explains a missing result. Only one short public phrase that clearly corresponds to the approved
// text leaves the page: the same words, ignoring numbers. Two equally close phrases say nothing.
const nearestProgram = String.raw`function (expected, sensitivePattern) {
  ${publicLinkCheck}
  const clean = s => (s || '').replace(/\s+/g, ' ').trim()
  const visible = e =>
    e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true }) &&
    !e.closest('[hidden],[inert],[aria-hidden=true]') &&
    e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0
  const words = s => s.toLowerCase().replace(/\p{Sc}?\d[\d.,]*/gu, ' # ').match(/[\p{L}\p{M}]+|#/gu) || []
  const wanted = words(expected)
  const elements = document.body.querySelectorAll('*')
  if (elements.length > 4096) return null
  let best = 0, closest = new Set()
  for (const e of elements) {
    if (e.matches('script,style,noscript,template') || !visible(e)) continue
    const text = clean(e.innerText)
    if (text === clean(expected)) return null
    if (!text || text.length > 80 || marked(e) || !publicLink(e.closest('a[href]')) ||
        e.closest('[rel=author],[itemprop=author],[data-author],textarea,select')) continue
    const found = words(text)
    if (!found.some(word => word !== '#')) continue
    const rest = [...found]
    const shared = wanted.filter(word => {
      const i = rest.indexOf(word)
      if (i >= 0) rest.splice(i, 1)
      return i >= 0
    }).length
    const score = shared / Math.max(wanted.length, found.length)
    if (score <= 0.5 || score < best) continue
    if (score > best) closest = new Set()
    best = score
    closest.add(text)
  }
  return { closest: closest.size === 1 ? [...closest][0] : null }
}`

type Command = {
  kind: 'fill' | 'submit' | 'open' | 'matches' | 'activate' | 'keyboard'
  actionPath?: string
  ref: string
  query?: string
  route?: string
  name?: string
  pressEnter?: boolean
  submit?: string | null
}

export async function observerDocument(
  cdp: CDPSession,
  approved: string[],
  routes: string[],
  explore = false,
  discoverEmpty = false,
) {
  // A blocked fetch must never become evidence of an empty result, even when page code catches the rejection.
  await cdp.send('Page.enable')
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    worldName: '__appraiseObserver',
    source: `addEventListener('securitypolicyviolation', ({ effectiveDirective }) => {
      if (['img-src', 'font-src', 'media-src', 'frame-src', 'child-src'].includes(effectiveDirective)) return
      globalThis.__blockedEffect = true
      if (!['manifest-src', 'base-uri'].includes(effectiveDirective)) globalThis.__blockedRender = true
    }, true)`,
  })
  async function frame() {
    const {
      frameTree: { frame },
    } = await cdp.send('Page.getFrameTree')
    return frame
  }
  async function call(sample?: Sample, command?: Command) {
    const before = await frame()
    if (sample && sample.documentId !== before.loaderId) return false
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
      frameId: before.id,
      worldName: '__appraiseObserver',
    })
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: program,
      returnByValue: true,
      silent: true,
      arguments: [
        approved,
        routes,
        resultItems,
        command ? { ...command, tree: sample?.tree } : null,
        explore,
        sensitivePathPattern,
        discoverEmpty,
      ].map(value => ({
        value,
      })),
    })
    if (exceptionDetails) throw new Error('OBSERVER_DOCUMENT_UNAVAILABLE')
    if (command) return result.value === true
    const after = await frame()
    if (!before.loaderId || before.loaderId !== after.loaderId || before.url !== after.url)
      throw new Error('OBSERVER_DOCUMENT_CHANGED')
    return { ...result.value, documentId: before.loaderId } as Sample
  }
  /** Null when the text is visible after all, or the page is too large to check. */
  async function nearest(expected: string) {
    const before = await frame()
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
      frameId: before.id,
      worldName: '__appraiseObserver',
    })
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: nearestProgram,
      returnByValue: true,
      silent: true,
      arguments: [{ value: expected }, { value: sensitivePathPattern }],
    })
    return exceptionDetails ? null : (result.value as { closest: string | null } | null)
  }
  return {
    nearest: (expected: string) => boundedRead(nearest(expected), 2500),
    read: () => boundedRead(call(), 2500) as Promise<Sample>,
    perform: (sample: Sample, command: Command) => boundedRead(call(sample, command), 2500) as Promise<boolean>,
  }
}
