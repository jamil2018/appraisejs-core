/** Engine-native multi-session browser fixture with one isolated driver and
 * wire scope per named session. Explicit private lifecycle acknowledgement for
 * every actual browser is separate from the aggregated native case result.
 */
export const seleniumSessionResourceSource = String.raw`// appraise-native-selenium-session-resources: v1
const {Builder,By,logging}=require('selenium-webdriver')
const chrome=require('selenium-webdriver/chrome')
const custody=require('./native-session-runtime.cjs')
const {createBrowserLifecycle,stopOwnedChromeLoading}=require('./lifecycle.cjs')
async function single(driver,selector){
  return driver.wait(async()=>{
    const elements=await driver.findElements(By.css(selector))
    if(elements.length>1)throw Error(custody.SAFE)
    if(!elements.length)return false
    const element=elements[0]
    return await element.isDisplayed()&&await element.isEnabled()?element:false
  },5000,custody.SAFE)
}
async function verifySuccess(driver,origin,contract){
  await driver.wait(async()=>{try{custody.expectedPath(origin,await driver.getCurrentUrl(),contract.successPath);return true}catch{return false}},10000,custody.SAFE)
  await single(driver,contract.successSelector)
}
function createSessions(resources,cancellation,refs){
  custody.preflight(refs)
  logging.getLogger('').setLevel(logging.Level.OFF)
  if(!process.env.CHROMEDRIVER_PATH||!process.env.CHROME_BIN)throw Error(custody.SAFE)
  const target=custody.targetURL()
  const byName=new Map(resources.map(resource=>[resource.name,resource]))
  const open=new Map(),opened=new Set()
  let active=null
  const current=async()=>{
    const resource=active&&open.get(active)
    if(!resource)throw Error(custody.SAFE)
    cancellation.check();resource.proxy.check()
    custody.pathOf(target.origin,await resource.context.driver.getCurrentUrl())
    if((await resource.context.driver.getAllWindowHandles()).length!==1)throw Error(custody.SAFE)
    return resource
  }
  async function closeOne(resource){
    if(!resource.closePromise)resource.closePromise=(async()=>{
      try{
        if(cancellation.signal.aborted)await stopOwnedChromeLoading(resource.context.driver).catch(()=>{})
        await resource.context.driver.quit()
        await resource.lifecycle.closed()
      }finally{await resource.proxy.close()}
    })()
    return resource.closePromise
  }
  return {
    async open({session}){
      cancellation.check()
      if(!byName.has(session)||opened.has(session))throw Error(custody.SAFE)
      opened.add(session)
      const proxy=await custody.createSessionProxy(target)
      const lifecycle=createBrowserLifecycle()
      let driver
      try{
        const options=new chrome.Options().addArguments('--headless=new','--proxy-server='+proxy.url,'--proxy-bypass-list=<-loopback>',
          '--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-features=WebRtcHideLocalIpsWithMdns')
        options.setChromeBinaryPath(process.env.CHROME_BIN)
        const service=new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH)
        service.setEnvironment(custody.childEnv())
        await lifecycle.launch()
        driver=await new Builder().forBrowser('chrome').setChromeOptions(options).setChromeService(service).build()
        const context={driver,baseURL:target.href,variables:new Map(),heldKeys:new Set(),pendingDialog:null,signal:cancellation.signal,
          policy:{navigate:(driver,url)=>driver.get(custody.pathOf(target.origin,url).href),currentUrl:driver=>driver.getCurrentUrl(),check:async()=>proxy.check()}}
        open.set(session,{context,proxy,lifecycle,definition:byName.get(session),authenticated:false})
        cancellation.check()
        await driver.manage().setTimeouts({pageLoad:15000,script:15000,implicit:0})
        await driver.get(target.href)
        if(!proxy.counts().reads)throw Error(custody.SAFE)
        active=session
        return (await current()).context
      }catch{
        if(driver){if(cancellation.signal.aborted)await stopOwnedChromeLoading(driver).catch(()=>{})
          try{await driver.quit();await lifecycle.closed()}catch{/* no fabricated close acknowledgment */}}
        open.delete(session)
        await proxy.close()
        throw Error(custody.SAFE)
      }
    },
    async switch({session}){
      if(!open.has(session))throw Error(custody.SAFE)
      active=session
      return (await current()).context
    },
    async authenticate({session}){
      const resource=await current(),contract=resource.definition.identity
      if(active!==session||!contract||resource.authenticated)throw Error(custody.SAFE)
      const {driver}=resource.context
      const {proxy}=resource
      const origin=target.origin
      try{
        const snapshot=custody.restoreCookie(origin,contract)
        if(snapshot){
          await driver.manage().addCookie(snapshot)
          await driver.get(new URL(contract.successPath,origin).href)
          await verifySuccess(driver,origin,contract)
          if(proxy.counts().authWrites!==0)throw Error(custody.SAFE)
        }else{
          await driver.get(new URL(contract.loginPath,origin).href)
          custody.expectedPath(origin,await driver.getCurrentUrl(),contract.loginPath)
          const username=await single(driver,contract.usernameSelector)
          const password=await single(driver,contract.passwordSelector)
          const submit=await single(driver,contract.submitSelector)
          if(!await driver.executeScript(custody.reviewFormScript,username,password,submit,contract,origin))throw Error(custody.SAFE)
          const values=custody.credential(contract.ref)
          proxy.arm(contract,values)
          await username.clear();await username.sendKeys(values.username)
          await password.clear();await password.sendKeys(values.password)
          await submit.click()
          // Native click can resolve before navigation/redirect receipt settle.
          // Verify exact success first, then the exact wire ticket, both bounded.
          await verifySuccess(driver,origin,contract)
          proxy.assertLogin()
          const cookies=(await driver.manage().getCookies()).filter(cookie=>cookie.name===contract.cookieName)
          if(cookies.length!==1)throw Error(custody.SAFE)
          custody.retainCookie(origin,contract,cookies[0])
        }
        proxy.check()
        resource.authenticated=true
        return resource.context
      }catch{throw Error(custody.SAFE)}
    },
    async close({session}){
      const resource=open.get(session)
      if(!resource)throw Error(custody.SAFE)
      await closeOne(resource)
      open.delete(session)
      if(active===session)active=null
      return active?(await current()).context:undefined
    },
    async check(){await current()},
    async finish(){
      let failed=false
      for(const resource of [...open.values()])try{await closeOne(resource)}catch{failed=true}
      open.clear();active=null
      if(failed)throw Error(custody.SAFE)
    },
  }
}
module.exports={createSessions}
`

/** Dedicated native node:test reporter, keyed by reviewed case ID instead of
 * filename so several sequential cases can reuse suite-local cookie snapshots.
 * Never forwards raw stdout, stderr, snippets, runtime values, errors or stack.
 */
export const seleniumSessionReporterSource = String.raw`module.exports=async function*(source){
  const invalid=[],cases=new Map(),terminalAssertions=new Map()
  let summary
  const id=/^[A-Za-z0-9._:-]{1,200}$/
  const row=caseId=>{if(!id.test(caseId))throw Error();if(!cases.has(caseId))cases.set(caseId,{caseId,steps:[]});return cases.get(caseId)}
  const safeMessage='Native session resource execution failed.'
  for await(const {type,data} of source){
    try{
      if(type==='test:diagnostic'&&data.message.startsWith('APPRAISE_SELENIUM_STEP ')){
        const value=JSON.parse(data.message.slice('APPRAISE_SELENIUM_STEP '.length))
        if(data.nesting!==0||!id.test(value.caseId)||!id.test(value.stepId)||!['passed','failed','error'].includes(value.status)||
          !Number.isFinite(value.durationMs)||value.durationMs<0)throw Error()
        row(value.caseId).steps.push({caseId:value.caseId,stepId:value.stepId,status:value.status,durationMs:value.durationMs,
          ...(value.status==='passed'?{}:{error:safeMessage})})
      }
      for(const [prefix,key] of [['APPRAISE_SELENIUM_FLOW_SKIP ','flowSkips'],['APPRAISE_SELENIUM_FLOW_DECISION ','flowDecisions']]){
        if(type!=='test:diagnostic'||!data.message.startsWith(prefix))continue
        const value=JSON.parse(data.message.slice(prefix.length)),skip=key==='flowSkips'
        if(data.nesting!==0||!id.test(value.caseId)||Object.keys(value).length!==3||
          !(skip?id.test(value.stepId)&&['branch','blocked'].includes(value.reason):id.test(value.id)&&['then','else','error'].includes(value.arm)))throw Error()
        const entry=row(value.caseId)
        entry[key]??=[]
        if(entry[key].length>=128)throw Error()
        entry[key].push(skip?{stepId:value.stepId,reason:value.reason}:{id:value.id,arm:value.arm})
      }
      if(type==='test:diagnostic'&&data.message.startsWith('APPRAISE_SELENIUM_LIFECYCLE ')){
        const value=JSON.parse(data.message.slice('APPRAISE_SELENIUM_LIFECYCLE '.length))
        if(data.nesting!==0||!id.test(value.caseId)||!['launch-intent','session-created','driver-quit-completed'].includes(value.event))throw Error()
        const entry=row(value.caseId);entry.lifecycle??=[];entry.lifecycle.push({caseId:value.caseId,event:value.event})
      }
      if(type==='test:pass'||type==='test:fail'){
        const match=/^([A-Za-z0-9._:-]+): /.exec(data.name)
        if(data.nesting!==0||!match||data.todo){invalid.push('unexpected native test');continue}
        const entry=row(match[1]);if(entry.outcome){invalid.push('duplicate test');continue}
        entry.outcome=data.skip?'skipped':type==='test:pass'?'passed':'failed'
        if(entry.outcome==='failed'){
          // Node can emit the terminal event before the associated diagnostics.
          // Retain only a canonical safe step identity, never native error text.
          const failure=data.details?.error?.cause?.message||data.details?.error?.message
          const canonical=typeof failure==='string'&&/^Step ([A-Za-z0-9._:-]{1,200}) failed: Native session resource execution failed\.$/.exec(failure)
          if(canonical)terminalAssertions.set(match[1],canonical[1])
          entry.error=safeMessage
        }
      }
      if(type==='test:summary'&&!data.file){if(summary)throw Error();summary={success:data.success,counts:data.counts}}
    }catch{invalid.push('invalid native session evidence')}
  }
  // Only the matching native terminal receipt and last failed diagnostic
  // establish an assertion. A driver/setup/teardown error cannot launder one.
  for(const entry of cases.values()){
    const matching=entry.steps.find(step=>step.status==='failed'&&step.stepId===terminalAssertions.get(entry.caseId))
    if(entry.outcome==='failed'&&matching)
      entry.error='Step '+matching.stepId+' failed: '+safeMessage
  }
  yield JSON.stringify({version:1,engine:'selenium',cases:[...cases.values()],invalid,summary})+'\n'
}
`
