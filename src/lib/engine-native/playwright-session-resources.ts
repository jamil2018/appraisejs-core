import { credentialReporterSource } from './playwright-credential'

/** Native Playwright fixture, launched by the normal Playwright runner. */
export const playwrightSessionFixtureSource = String.raw`const {test:base}=require('@playwright/test')
const {withOwnedBrowser}=require('./lifecycle.cjs')
const custody=require('./native-session-runtime.cjs')
const test=base.extend({
  browser:[async({playwright,browserName,connectOptions},use)=>{
    if(browserName!=='chromium'||connectOptions)throw Error(custody.SAFE)
    await withOwnedBrowser(()=>playwright.chromium.launch({
      headless:true,env:custody.childEnv(),
      ...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{}),
      args:['--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']
    }),use)
  },{scope:'worker',timeout:60000}]
})
module.exports={test}
`

// Reuse the exact existing value-free native reporter. Its JSON format is
// consumed directly by the current native result parser.
export const playwrightSessionReporterSource = credentialReporterSource.replace(
  "    if(a.type==='appraise.policyDenied'",
  String.raw`    if(['appraise.flowSkip','appraise.flowDecision'].includes(a.type)){
      try{
        if(typeof a.description!=='string'||a.description.length>1000)continue
        const value=JSON.parse(a.description),id=/^[A-Za-z0-9._:-]{1,200}$/
        const skip=a.type==='appraise.flowSkip'
        if(Object.keys(value).length!==2||
           !(skip?id.test(value.stepId)&&['branch','blocked'].includes(value.reason):id.test(value.id)&&['then','else','error'].includes(value.arm)))continue
        const safe=skip?{stepId:value.stepId,reason:value.reason}:{id:value.id,arm:value.arm}
        output.push({type:a.type,description:JSON.stringify(safe)})
      }catch{}
      continue
    }
    if(a.type==='appraise.policyDenied'`,
)

/** Context ownership and authentication are engine-native direct functions.
 * No runtime Action dispatch, generated code compilation, or ambient profile.
 */
export const playwrightSessionResourceSource = String.raw`// appraise-native-playwright-session-resources: v1
const custody=require('./native-session-runtime.cjs')
const path=require('node:path')
function assertReporter(info){
  const expected=path.resolve(__dirname,'session-reporter.cjs')
  if(info.config.reporter.length!==1||info.config.reporter[0][0]!==expected||info.project.use.trace!=='off'||
     info.project.use.screenshot!=='off'||info.project.use.video!=='off'||process.env.PLAYWRIGHT_NO_COPY_PROMPT!=='1')
    throw Error(custody.SAFE)
}
async function single(page,selector){
  const field=page.locator(selector)
  await field.waitFor({state:'visible',timeout:5000})
  if(await field.count()!==1||!await field.isEnabled())throw Error(custody.SAFE)
  return field
}
async function verifySuccess(page,origin,contract){
  custody.expectedPath(origin,page.url(),contract.successPath)
  const ready=page.locator(contract.successSelector)
  await ready.waitFor({state:'visible',timeout:5000})
  if(await ready.count()!==1)throw Error(custody.SAFE)
}
function createSessions(browser,resources,testInfo,refs){
  custody.preflight(refs)
  assertReporter(testInfo)
  const target=custody.targetURL()
  const byName=new Map(resources.map(resource=>[resource.name,resource]))
  const open=new Map()
  const opened=new Set()
  let active=null
  const current=()=>{
    const resource=active&&open.get(active)
    if(!resource||resource.page.isClosed()||resource.unexpectedPage)throw Error(custody.SAFE)
    resource.proxy.check();custody.pathOf(target.origin,resource.page.url())
    return resource
  }
  async function closeOne(resource){
    try{await resource.context.close()}finally{await resource.proxy.close()}
  }
  return {
    async open({session}){
      custody.cancellationCheck()
      if(!byName.has(session)||opened.has(session))throw Error(custody.SAFE)
      opened.add(session)
      const proxy=await custody.createSessionProxy(target)
      let context
      try{
        context=await browser.newContext({proxy:{server:proxy.url,bypass:'<-loopback>'},serviceWorkers:'block',acceptDownloads:false,
          ignoreHTTPSErrors:false,javaScriptEnabled:true})
        await context.route('**/*',route=>{
          try{custody.pathOf(target.origin,route.request().url());return route.continue()}
          catch{return route.abort('blockedbyclient')}
        })
        await context.routeWebSocket('**/*',socket=>socket.close())
        const page=await context.newPage()
        const entry={context,page,proxy,definition:byName.get(session),authenticated:false,unexpectedPage:false}
        open.set(session,entry)
        context.on('page',unexpected=>{if(unexpected!==page){entry.unexpectedPage=true;void unexpected.close().catch(()=>{})}})
        await page.goto(target.href,{timeout:15000})
        if(!proxy.counts().reads)throw Error(custody.SAFE)
        active=session
        current()
        return page
      }catch{
        if(context)await context.close().catch(()=>{})
        await proxy.close()
        open.delete(session)
        throw Error(custody.SAFE)
      }
    },
    async switch({session}){
      if(!open.has(session))throw Error(custody.SAFE)
      active=session
      return current().page
    },
    async authenticate({session}){
      const resource=current(),contract=resource.definition.identity
      if(active!==session||!contract||resource.authenticated)throw Error(custody.SAFE)
      const {page,context,proxy}=resource
      const origin=target.origin
      try{
        const snapshot=custody.restoreCookie(origin,contract)
        if(snapshot){
          const {expiry,...cookie}=snapshot
          await context.addCookies([{...cookie,...(expiry===undefined?{}:{expires:expiry})}])
          await page.goto(new URL(contract.successPath,origin).href,{timeout:15000})
          await verifySuccess(page,origin,contract)
          if(proxy.counts().authWrites!==0)throw Error(custody.SAFE)
        }else{
          await page.goto(new URL(contract.loginPath,origin).href,{timeout:15000})
          custody.expectedPath(origin,page.url(),contract.loginPath)
          const username=await single(page,contract.usernameSelector)
          const password=await single(page,contract.passwordSelector)
          const submit=await single(page,contract.submitSelector)
          const handles=await Promise.all([username.elementHandle(),password.elementHandle(),submit.elementHandle()])
          try{
            const valid=await page.evaluate(({username,password,submit,contract,origin})=>{
              const form=username.form
              return window===window.top&&location.origin===origin&&location.pathname===contract.loginPath&&!location.search&&
                username instanceof HTMLInputElement&&password instanceof HTMLInputElement&&
                ['text','email'].includes(username.type)&&password.type==='password'&&username.name===contract.usernameField&&password.name===contract.passwordField&&
                form instanceof HTMLFormElement&&password.form===form&&submit.form===form&&
                (submit instanceof HTMLButtonElement||submit instanceof HTMLInputElement)&&submit.type==='submit'&&
                !username.disabled&&!password.disabled&&!submit.disabled&&!username.readOnly&&!password.readOnly&&
                form.method.toLowerCase()==='post'&&form.enctype==='application/x-www-form-urlencoded'&&
                (!form.target||form.target==='_self')&&!submit.hasAttribute('formaction')&&!submit.hasAttribute('formmethod')&&
                !submit.hasAttribute('formtarget')&&!submit.hasAttribute('formenctype')&&
                new URL(form.action).origin===origin&&new URL(form.action).pathname===contract.submitPath&&!new URL(form.action).search&&!new URL(form.action).hash
            },{username:handles[0],password:handles[1],submit:handles[2],contract,origin})
            if(!valid)throw Error(custody.SAFE)
            const values=custody.credential(contract.ref)
            proxy.arm(contract,values)
            await handles[0].fill(values.username)
            await handles[1].fill(values.password)
            await Promise.all([page.waitForURL(new URL(contract.successPath,origin).href,{timeout:15000}),handles[2].click()])
          }finally{for(const handle of handles)if(handle)await handle.dispose().catch(()=>{})}
          proxy.assertLogin()
          await verifySuccess(page,origin,contract)
          const cookies=(await context.cookies(origin)).filter(cookie=>cookie.name===contract.cookieName)
          if(cookies.length!==1)throw Error(custody.SAFE)
          const {expires,...cookie}=cookies[0]
          custody.retainCookie(origin,contract,{...cookie,...(expires>0?{expiry:Math.floor(expires)}:{})})
        }
        proxy.check()
        resource.authenticated=true
        return page
      }catch{throw Error(custody.SAFE)}
    },
    async close({session}){
      const resource=open.get(session)
      if(!resource)throw Error(custody.SAFE)
      await closeOne(resource)
      open.delete(session)
      if(active===session)active=null
      return active?current().page:undefined
    },
    check(){current()},
    async finish(){
      let failed=false
      for(const resource of [...open.values()]){
        try{await closeOne(resource)}catch{failed=true}
      }
      open.clear();active=null
      if(failed)throw Error(custody.SAFE)
    },
  }
}
module.exports={createSessions}
`
