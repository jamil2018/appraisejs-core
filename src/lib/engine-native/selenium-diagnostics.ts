import { z } from 'zod'
import { seleniumStockSelector } from './selenium-selector'

const selector = seleniumStockSelector
const target = z.object({ target: selector }).strict()
const coordinate = z.number().int().min(-100000).max(100000)
const dimension = z.number().int().min(0).max(100000)
const viewport = z.number().int().min(1).max(10000)
const cookieName = z.string().regex(/^[A-Za-z0-9_!#$%&'*+.^\x60|~-]{1,100}$/)
const cookieValue = z
  .string()
  .max(2000)
  .regex(/^[\x21-\x3A\x3C-\x7E]*$/)
const op = <T extends z.ZodType>(id: string, schema: T, fn: string, mutating = false) =>
  [id, schema, fn, mutating] as const
export const diagnosticSeleniumOperations = [
  op('browser.viewport.set', z.object({ width: viewport, height: viewport }).strict(), 'setNativeViewport', true),
  op(
    'browser.element.property.assertion.assert.element.bounding.box',
    z.object({ elementName: selector, x: coordinate, y: coordinate, width: dimension, height: dimension }).strict(),
    'assertBoundingBox',
  ),
  op(
    'browser.browser.state.set.browser.cookie',
    z.object({ name: cookieName, value: cookieValue }).strict(),
    'setBrowserCookie',
    true,
  ),
  op(
    'browser.browser.assertion.assert.browser.cookie',
    z.object({ name: cookieName, expected: cookieValue }).strict(),
    'assertBrowserCookie',
  ),
  op('browser.browser.state.clear.browser.cookies', z.object({}).strict(), 'clearBrowserCookies', true),
  op('browser.assertions.no-horizontal-overflow', z.object({}).strict(), 'assertNoOverflow'),
  op('browser.assertions.persisted', target, 'assertPersisted'),
  op('browser.assertions.accessible', target, 'assertAccessibleNameHeuristic'),
  op('browser.assertions.no-console-errors', z.object({}).strict(), 'assertNoConsoleErrors'),
  op('browser.assertions.no-failed-network-requests', z.object({}).strict(), 'assertNoFailedNetwork'),
] as const
export const seleniumDiagnosticBidiIds = new Set<string>([
  'browser.viewport.set',
  'browser.assertions.no-console-errors',
  'browser.assertions.no-failed-network-requests',
])

export const diagnosticSeleniumActionSource = `
async function setNativeViewport({driver},{width,height}) {
  const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
  const domain=await BrowsingContext.create(driver)
  await domain.setViewport({context:await driver.getWindowHandle(),viewport:{width,height}})
  const actual=await driver.executeScript(()=>({width:innerWidth,height:innerHeight}))
  assert.deepEqual(actual,{width,height},'Native viewport dimensions differ')
}
async function assertBoundingBox({driver},{elementName,x,y,width,height}) {
  const e=await one(driver,elementName)
  if(!await visibility(driver,e))throw new Error('Reviewed element has no visible bounding box')
  const actual=await driver.executeScript(e=>{const r=e.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}},e)
  assert.deepEqual(actual,{x,y,width,height},'Native viewport bounding box differs')
}
async function ownedCookieUrl(context) {
  const current=new URL(await context.driver.getCurrentUrl())
  if(current.origin!==new URL(context.baseURL).origin||!['http:','https:'].includes(current.protocol))
    throw new Error('Cookie operation requires the selected deployment origin')
  return current
}
async function setBrowserCookie(context,{name,value}) {
  const url=await ownedCookieUrl(context)
  const path=url.pathname.slice(0,url.pathname.lastIndexOf('/')+1)||'/'
  await context.driver.manage().addCookie({name,value,path,secure:url.protocol==='https:'})
}
async function assertBrowserCookie(context,{name,expected}) {
  await ownedCookieUrl(context)
  const matches=(await context.driver.manage().getCookies()).filter(cookie=>cookie.name===name)
  if(matches.length>1)throw new Error('Cookie name is ambiguous in the current URL')
  assert.equal(matches[0]?.value??'',expected)
}
async function clearBrowserCookies(context) {
  await ownedCookieUrl(context)
  // The ordinary WebDriver DELETE command clears only cookies visible at the current domain.
  // Chromium's owned-session native command clears the whole fresh browser profile,
  // matching this action's context-wide semantics.
  if((await context.driver.getCapabilities()).get('browserName')!=='chrome')throw new Error('Context-wide cookie clearing requires qualified Chrome')
  await context.driver.sendDevToolsCommand('Network.clearBrowserCookies',{})
}
async function assertNoOverflow({driver}) {
  assert.ok(await driver.executeScript(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),'Document has horizontal overflow')
}
async function assertPersisted(context,{target}) {await assertVisible(context,{target})}
async function assertAccessibleNameHeuristic({driver},{target}) {
  const e=await one(driver,target)
  const name=await driver.executeScript(element=>{
    const labelledBy=element.getAttribute('aria-labelledby')?.split(/\\s+/).map(id=>document.getElementById(id)?.textContent??'').join(' ')
    const labels='labels' in element?Array.from(element.labels??[]).map(label=>label.textContent??'').join(' '):''
    return [element.getAttribute('aria-label'),labelledBy,labels,element.getAttribute('alt'),element.getAttribute('title'),element.getAttribute('placeholder'),element.textContent].find(value=>value?.trim())??''
  },e)
  assert.ok(name,'Target has no accessible name')
}
async function startBrowserDiagnostics(context,flags) {
  if(!flags.console&&!flags.network)return
  const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
  const domain=await BrowsingContext.create(context.driver)
  const root=await context.driver.getWindowHandle()
  const known=new Set([root]), state={console:0,network:0,navAt:Date.now(),flags,subscriptions:[],unknownConsole:false,unknownNetwork:false}
  context.diagnostics=state
  const attach=async(descriptor,callback)=>state.subscriptions.push(await domain.addCallback(descriptor,callback))
  const increment=key=>state[key]=Math.min(state[key]+1,10001)
  await attach(BrowsingContext.CONTEXT_CREATED,event=>{if(known.has(event.parent))known.add(event.context)})
  const nav=event=>{if(known.has(event.context))state.navAt=Date.now()}
  await attach(BrowsingContext.NAVIGATION_COMMITTED,nav)
  await attach(BrowsingContext.FRAGMENT_NAVIGATED,nav)
  const tree=await domain.getTree({root})
  if(tree.contexts.length!==1||tree.contexts[0].context!==root)throw new Error('Cannot establish native diagnostic page scope')
  const visit=node=>{known.add(node.context);for(const child of node.children??[])visit(child)}
  visit(tree.contexts[0])
  if(flags.console){
    const {Log}=require('selenium-webdriver/bidi/generated/log')
    const log=await Log.create(context.driver)
    state.subscriptions.push(await log.addCallback(Log.ENTRY_ADDED,data=>{
      if(data.level!=='error')return
      if(known.has(data.source?.context))increment('console')
      else if(!data.source?.context)state.unknownConsole=true
    }))
  }
  if(flags.network){
    const {Network}=require('selenium-webdriver/bidi/generated/network')
    const network=await Network.create(context.driver)
    const check=event=>{if(known.has(event.context))increment('network');else if(!event.context)state.unknownNetwork=true}
    state.subscriptions.push(await network.addCallback(Network.FETCH_ERROR,check))
    state.subscriptions.push(await network.addCallback(Network.RESPONSE_STARTED,event=>{if(event.response.status>=400)check(event)}))
  }
}
async function nativeDiagnosticRouteSettled(context) {
  const deadline=Date.now()+15000
  const path=()=>context.driver.getCurrentUrl().then(url=>new URL(url).pathname)
  let last=await path(),stable=Date.now()
  while(Date.now()<deadline){
    context.signal.throwIfAborted()
    await sleep(50,undefined,{signal:context.signal})
    const next=await path()
    if(next!==last){last=next;stable=Date.now();continue}
    if(Date.now()-stable<500||Date.now()-context.diagnostics.navAt<500)continue
    let quiet=false
    try{
      quiet=await context.driver.executeAsyncScript((remaining,done)=>{
        if(document.readyState==='loading'){done(false);return}
        let last=Date.now(),settled=false
        const obs=new MutationObserver(()=>last=Date.now())
        const finish=value=>{if(settled)return;settled=true;obs.disconnect();clearInterval(poll);clearTimeout(limit);done(value)}
        obs.observe(document,{subtree:true,childList:true,attributes:true})
        const poll=setInterval(()=>{if(Date.now()-last>=300)finish(true)},50)
        const limit=setTimeout(()=>finish(false),remaining)
      },Math.max(1,deadline-Date.now()))
    }catch{context.signal.throwIfAborted()}
    if(quiet&&await path()===last&&Date.now()-context.diagnostics.navAt>=500)return
  }
  throw new Error('Native diagnostics page did not settle within the bounded observation window')
}
async function assertNoConsoleErrors(context) {
  if(!context.diagnostics?.flags.console)throw new Error('Native console diagnostics were not initialized')
  await nativeDiagnosticRouteSettled(context)
  if(context.diagnostics.unknownConsole)throw new Error('Unscoped native console error could not be attributed')
  assert.equal(context.diagnostics.console,0,'Browser console or page errors were recorded')
}
async function assertNoFailedNetwork(context) {
  if(!context.diagnostics?.flags.network)throw new Error('Native network diagnostics were not initialized')
  await nativeDiagnosticRouteSettled(context)
  if(context.diagnostics.unknownNetwork)throw new Error('Unscoped native network error could not be attributed')
  assert.equal(context.diagnostics.network,0,'Failed browser network activity was recorded')
}
Object.assign(module.exports,{setNativeViewport,assertBoundingBox,setBrowserCookie,assertBrowserCookie,clearBrowserCookies,assertNoOverflow,assertPersisted,assertAccessibleNameHeuristic,startBrowserDiagnostics,assertNoConsoleErrors,assertNoFailedNetwork})
`
