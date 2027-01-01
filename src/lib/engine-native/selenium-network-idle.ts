export const seleniumNetworkIdleSource = `
// This is a native WebDriver BiDi observation, not a DOM readiness approximation.
// Start before first navigation; wait for a selected context's exact request lifecycles.
async function startNativeNetworkIdle(context){
 const {driver}=context
 const {Network}=require('selenium-webdriver/bidi/generated/network')
 const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
 const domain=await Network.create(driver),browsing=await BrowsingContext.create(driver)
 const state={active:new Map(),last:new Map(),invalid:false,browsing,subscriptions:[]}
 const key=event=>typeof event?.request?.request==='string'&&Number.isSafeInteger(event.redirectCount)
  ?JSON.stringify([event.context??null,event.request.request,event.redirectCount]):null
 const touch=event=>{
  const ctx=event.context??null
  if(state.last.size>=1024&&!state.last.has(ctx)){state.invalid=true;return}
  state.last.set(ctx,Date.now())
 }
 const complete=event=>{
  const id=key(event)
  if(!id){state.invalid=true;return}
  // The completion listeners are installed before the starts listener;
  // a pre-observation about:blank completion doesn't establish activity.
  if(state.active.delete(id))touch(event)
 }
 state.subscriptions.push(await domain.addCallback(Network.RESPONSE_COMPLETED,complete))
 state.subscriptions.push(await domain.addCallback(Network.FETCH_ERROR,complete))
 state.subscriptions.push(await browsing.addCallback(BrowsingContext.CONTEXT_DESTROYED,event=>{
  for(const [id,entry] of state.active)if(entry===event.context)state.active.delete(id)
  state.last.delete(event.context)
 }))
 state.subscriptions.push(await domain.addCallback(Network.BEFORE_REQUEST_SENT,event=>{
  const id=key(event)
  if(!id||state.active.has(id)||state.active.size>=2048){state.invalid=true;return}
  state.active.set(id,event.context??null)
  touch(event)
 }))
 context.networkIdle=state
}
async function waitNativeNetworkIdle(context,timeout=10000){
 const {driver,signal,networkIdle:state}=context
 if(!state)throw Error('Native network-idle observation was not initialized before navigation')
 const root=await driver.getWindowHandle(),start=Date.now(),deadline=start+timeout
 while(Date.now()<deadline){
  signal.throwIfAborted()
  if(state.invalid)throw Error('Native network-idle evidence unavailable')
  if(await driver.getWindowHandle()!==root)throw Error('Selected native browser context changed')
  const tree=await state.browsing.getTree({root})
  if(tree.contexts.length!==1||tree.contexts[0].context!==root)throw Error('Native network-idle scope unavailable')
  const scoped=new Set([null])
  const visit=node=>{scoped.add(node.context);for(const child of node.children??[])visit(child)}
  visit(tree.contexts[0])
  const active=[...state.active.values()].some(id=>scoped.has(id))
  const last=Math.max(start,...[...state.last.entries()].filter(([id])=>scoped.has(id)).map(([,time])=>time))
  if(!active&&Date.now()-last>=500&&await driver.executeScript('return document.readyState')!=='loading'){
   // The ready-state command may have yielded to an incoming request event.
   const activeNow=[...state.active.values()].some(id=>scoped.has(id))
   const lastNow=Math.max(start,...[...state.last.entries()].filter(([id])=>scoped.has(id)).map(([,time])=>time))
   if(!state.invalid&&!activeNow&&Date.now()-lastNow>=500)return
  }
  await sleep(50,undefined,{signal})
 }
 throw Error('Native network did not remain idle for 500 milliseconds within the bounded wait')
}
Object.assign(module.exports,{startNativeNetworkIdle})
`
