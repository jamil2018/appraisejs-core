import type { CDPSession } from 'playwright'
export type ObserverNode = {
  role: string
  name: string
  region: 'header' | 'main'
  enabled: boolean
  ref: string
  parent: string | null
  locator: string | null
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

export const resultItems =
  ':is(article, [role="article"], [role="listitem"], li, a[href]):not(header *, nav *, footer *, [role="banner"] *)'

type Field = { ref: string; name: string; submit: string | null }
export type Sample = {
  tree: ObserverNode[]
  complete: boolean
  limitations: string[]
  access: boolean
  matches: boolean
  hiddenMatches: boolean
  emptySignals: string[]
  fields: Field[]
  links: Array<{ ref: string; route: string }>
  documentId: string
}

// Static program in a private world. The page cannot redefine the DOM methods used for measurements.
// Inputs are CDP value arguments, never interpolated expressions. No text is returned outside the allowlist.
const program = String.raw`function (approved, routes, items, command) {
  const elements = document.querySelectorAll(
    'header,main,[role=banner],[role=main],form,input,button,a[href],h1,h2,h3,h4,h5,h6,[role=heading],[role=button],[role=status],[role=alert],output,p,article,li,div,span',
  )
  const visible = e =>
    !!e &&
    e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true }) &&
    !e.closest('[hidden],[inert],[aria-hidden=true]') &&
    e.getClientRects().length > 0 &&
    e.getBoundingClientRect().width > 0 &&
    e.getBoundingClientRect().height > 0
  const enabled = e => {
    const box = e.getBoundingClientRect()
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || !e.contains(document.elementFromPoint(x, y)))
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
  const clean = s => (s || '').slice(0, 256).replace(/\s+/g, ' ').trim()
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
  const world = (globalThis.__journey ||= { refs: new WeakMap(), next: 0 })
  const ref = e => {
    if (!world.refs.has(e)) world.refs.set(e, 'n' + ++world.next)
    return world.refs.get(e)
  }
  const nodes = new Map(),
    tree = [],
    fields = [],
    links = []
  const limitations = []
  if (globalThis.__blockedEffect) limitations.push('policy')
  if (document.readyState !== 'complete' || document.querySelector('[aria-busy=true]')) limitations.push('loading')
  if (elements.length > 1024) limitations.push('limit')
  if (document.querySelector('iframe,frame')) limitations.push('frame')
  let complete = !limitations.length
  let access = false
  for (const e of Array.from(elements).slice(0, 1024)) {
    if (!visible(e)) continue
    if (
      e.matches(
        'input[type=password],input[type=email],[autocomplete=current-password],[autocomplete=one-time-code]',
      )
    ) {
      access = true
      continue
    }
    if (e instanceof HTMLInputElement && !field(e)) continue
    const text = clean(e.innerText)
    const label = field(e)
      ? clean(
          e.getAttribute('aria-label') ||
            Array.from(e.labels || []).filter(visible)[0]?.innerText ||
            e.placeholder,
        )
      : text === e.textContent?.trim() && !Array.from(e.children).some(c => !visible(c))
        ? text
        : ''
    const search = /^search(?: posts| site| articles)?(?:…|\.\.\.)?$/i.test(label)
    const name = approved.includes(label) || search ? label : ''
    let role = e.matches('header,[role=banner]')
      ? 'banner'
      : e.matches('main,[role=main]')
        ? 'main'
        : e.matches('form')
          ? 'form'
          : field(e)
            ? e.type === 'search' || search
              ? 'searchbox'
              : 'textbox'
            : e.matches('button,[role=button]')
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
    }
    nodes.set(e, node)
    tree.push(node)
    if (tree.length >= 128) {
      limitations.push('limit')
      complete = false
      break
    }
    if (role === 'link' && !e.target && !e.hasAttribute('download') && !e.hasAttribute('ping')) {
      const route = safePath(e.href)
      if (route) links.push({ ref: node.ref, route })
    }
  }
  // Accept one simple search field with no extra successful fields or per-button overrides.
  for (const [e, node] of nodes) {
    if (node.role !== 'searchbox' || !node.enabled || !e.form) continue
    const form = e.form
    if (
      form.method !== 'get' ||
      form.target ||
      safePath(form.action) !== location.pathname ||
      (e.name && !/^(q|search|term|query|s)$/i.test(e.name))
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
    fields.push({ ref: node.ref, name: e.name, submit: button ? ref(button) : null })
  }
  const results = Array.from(document.querySelectorAll(items))
  const matches = results.some(visible)
  // A zero count over familiar card selectors is not proof of absence. Require a sole, plain
  // empty message in the complete output section immediately following the search form, or a
  // standalone response containing only the message. Never return the text of other results.
  const emptySignals = []
  for (const [element, node] of nodes) {
    if (!node.name || !node.enabled || element.children.length || node.region !== 'main') continue
    const area = element.parentElement
    if (!area || ![document.body, ...document.querySelectorAll('main > section')].includes(area)) continue
    if (area !== document.body) {
      if (!area.previousElementSibling?.matches('form') || document.querySelectorAll('main > section').length !== 1) continue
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
    return { tree, complete, limitations, access, matches, fields, links, emptySignals, hiddenMatches: !matches && results.length > 0 }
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
  if (node.role !== 'searchbox') return false
  if (command.kind === 'matches') return e.value === command.query
  if (command.kind === 'fill') {
    e.focus()
    if (!e.isConnected || document.activeElement !== e || !field(e) || !visible(e) || !enabled(e)) return false
    e.value = command.query
    e.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return true
  }
  if (command.kind !== 'submit' || e.value !== command.query) return false
  const intent = fields.find(f => f.ref === node.ref)
  if (!intent || intent.name !== command.name || intent.submit !== command.submit) return false
  if (intent.submit)
    Array.from(e.form.elements)
      .find(b => ref(b) === intent.submit)
      .click()
  else e.form.requestSubmit()
  return true
}`

type Command = {
  kind: 'fill' | 'submit' | 'open' | 'matches'
  ref: string
  query?: string
  route?: string
  name?: string
  submit?: string | null
}

export async function observerDocument(cdp: CDPSession, approved: string[], routes: string[]) {
  // A blocked fetch must never become evidence of an empty result, even when page code catches the rejection.
  await cdp.send('Page.enable')
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    worldName: '__appraiseObserver',
    source: "addEventListener('securitypolicyviolation', () => { globalThis.__blockedEffect = true }, true)",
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
      arguments: [approved, routes, resultItems, command ? { ...command, tree: sample?.tree } : null].map(value => ({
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
  return {
    read: () => boundedRead(call(), 2500) as Promise<Sample>,
    perform: (sample: Sample, command: Command) => boundedRead(call(sample, command), 2500) as Promise<boolean>,
  }
}
