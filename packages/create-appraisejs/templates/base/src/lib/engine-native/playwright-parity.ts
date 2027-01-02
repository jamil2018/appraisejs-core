import type { PlaywrightNativeFunction } from './playwright-coverage'

const action = (name: string, body: string, mutates = false): PlaywrightNativeFunction => ({
  name,
  body,
  ...(mutates ? { mutates: true } : {}),
})

/** These two assertions preserve the existing operation's exact limited scope:
 * accessible-name heuristic, and visible persisted-result target. Neither is
 * a comprehensive accessibility or database-persistence test. */
export const simpleParityFunctions: Record<string, PlaywrightNativeFunction> = {
  'browser.assertions.accessible': action(
    'checkAccessibleName',
    `const named = await page.locator(input.target).evaluate(element => {
    const labelledBy = element.getAttribute('aria-labelledby')?.split(/\\s+/).map(id=>document.getElementById(id)?.textContent ?? '').join(' ')
    const labels = 'labels' in element ? Array.from(element.labels ?? []).map(label=>label.textContent ?? '').join(' ') : ''
    return [element.getAttribute('aria-label'),labelledBy,labels,element.getAttribute('alt'),element.getAttribute('title'),element.getAttribute('placeholder'),element.textContent].some(value=>value?.trim())
  }); expect(named).toBe(true)`,
  ),
  'browser.assertions.persisted': action(
    'checkPersistedTargetVisible',
    'await expect(page.locator(input.target)).toBeVisible()',
  ),
}

export const diagnosticOperationIds = new Set([
  'browser.assertions.no-console-errors',
  'browser.assertions.no-failed-network-requests',
])

const random = (name: string, method: string) =>
  action(
    name,
    `const { faker } = await import('@faker-js/faker'); putVariable(state,input.variableName,faker.${method}(),'synthetic')`,
  )
const randomPrefix = 'browser.random.data.generate.random.'
export const randomParityFunctions: Record<string, PlaywrightNativeFunction> = {
  [randomPrefix + 'address.and.save.in.variable']: random('generateAddress', 'location.streetAddress'),
  [randomPrefix + 'email.and.save.in.variable']: random('generateEmail', 'internet.email'),
  [randomPrefix + 'first.name.and.save.in.variable']: random('generateFirstName', 'person.firstName'),
  [randomPrefix + 'full.name.and.save.in.variable']: random('generateFullName', 'person.fullName'),
  [randomPrefix + 'last.name.and.save.in.variable']: random('generateLastName', 'person.lastName'),
  [randomPrefix + 'phone.and.save.in.variable']: random('generatePhone', 'phone.number'),
  [randomPrefix + 'unique.text.and.save.in.variable']: random('generateUniqueText', 'string.uuid'),
}
export const statefulParityFunctions: Record<string, PlaywrightNativeFunction> = {
  ...randomParityFunctions,
  'browser.assertions.no-console-errors': action(
    'checkNoConsoleErrors',
    'await waitForDiagnosticSettle(page); expect(state.diagnostics.console).toBe(0)',
  ),
  'browser.assertions.no-failed-network-requests': action(
    'checkNoFailedNetworkRequests',
    'await waitForDiagnosticSettle(page); expect(state.diagnostics.network).toBe(0)',
  ),
  'browser.synchronization.wait.for.popup': action(
    'storeNextPopup',
    `const popup = await page.waitForEvent('popup',{timeout:10000}); state.variables.set(input.variableName,{type:'page',value:popup})`,
  ),
}

// Counts only: diagnostic payloads, URLs, console text and errors never enter
// the Action's state or the JSON report. Native context scope covers popups.
export const diagnosticSource = `function attachDiagnostics(state,page) {
  const context = page.context()
  const diagnostic = { console:0, network:0 }
  state.diagnostics = diagnostic
  const consoleError = message => { if(message.type() === 'error') diagnostic.console++ }
  const pageError = () => { diagnostic.console++ }
  const requestFailed = () => { diagnostic.network++ }
  const httpFailed = response => { if(response.status() >= 400) diagnostic.network++ }
  const listeners = [['console',consoleError],['weberror',pageError],['requestfailed',requestFailed],['response',httpFailed]]
  for (const [name, listener] of listeners) context.on(name,listener)
  state.detachDiagnostics = () => { for (const [name,listener] of listeners) context.off(name,listener) }
}

async function waitForDiagnosticSettle(page) {
  const deadline = Date.now()+15000
  await page.waitForLoadState('domcontentloaded',{timeout:15000})
  let lastPath = new URL(page.url()).pathname, stableSince = Date.now(), navAt = Date.now()
  const onNav = () => { navAt=Date.now() }
  page.on('framenavigated',onNav)
  try {
    while(Date.now()<deadline) {
      await new Promise(resolve=>setTimeout(resolve,50))
      const path = new URL(page.url()).pathname
      if(path!==lastPath) { lastPath=path;stableSince=Date.now();continue }
      if(Date.now()-stableSince<500 || Date.now()-navAt<500) continue
      const quiet=await page.evaluate(deadline=>{
        return new Promise(resolve=>{
          let lastMutation=Date.now(), settled=false
          const observer=new MutationObserver(()=>{lastMutation=Date.now()})
          observer.observe(document,{subtree:true,childList:true,attributes:true})
          const finish=quiet=>{if(settled)return;settled=true;observer.disconnect();clearTimeout(timer);resolve(quiet)}
          const timer=setTimeout(()=>finish(false),Math.max(0,deadline-Date.now()))
          const tick=()=>{if(settled)return;if(Date.now()-lastMutation>=300)finish(true);else setTimeout(tick,50)}
          tick()
        })
      },deadline).catch(()=>false)
      if(quiet)return
    }
    // Lack of settled evidence cannot become a diagnostic pass.
    throw Error('Page did not settle before the diagnostic observation deadline.')
  } finally {page.off('framenavigated',onNav)}
}`
