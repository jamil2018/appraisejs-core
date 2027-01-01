/** Optional managed-only native HTTP policy. Exact source is retained in exported
 * artifacts, but no policy is installed without the explicit supervisor flag. */
export const seleniumManagedPolicySource = `// APPRAISE_NATIVE_SELENIUM_POLICY_V1
const http=require('node:http')
const {setTimeout:sleep}=require('node:timers/promises')
const safeMethods=new Set(['GET','HEAD'])
const hopHeaders=new Set(['connection','proxy-connection','proxy-authenticate','proxy-authorization','keep-alive','te','trailer','transfer-encoding','upgrade'])
function filteredHeaders(headers){
  const connection=String(headers.connection??'').toLowerCase().split(',').map(item=>item.trim())
  return Object.fromEntries(Object.entries(headers).filter(([key])=>!hopHeaders.has(key.toLowerCase())&&!connection.includes(key.toLowerCase())))
}
function allowedRequest(origin,method,raw){
  try{
    const url=new URL(raw)
    return safeMethods.has(method)&&url.protocol==='http:'&&url.origin===origin&&!url.username&&!url.password&&!url.hash
  }catch{return false}
}
function explain(origin,method,raw){
  if(!safeMethods.has(method))return 'Managed native policy denied a non-read HTTP method'
  try{if(new URL(raw).origin!==origin)return 'Managed native policy denied an external origin'}catch{}
  return 'Managed native policy denied an unsupported URL or channel'
}
async function createManagedPolicy(target,options,configuration={}){
  const mode=process.env.APPRAISE_NATIVE_POLICY
  if(!mode)return {attach:async()=>{},navigate:(driver,url)=>driver.get(url),check:async()=>{},finish:async()=>{},close:async()=>{}}
  if(mode!=='1')throw new Error('Invalid managed native policy selection')
  if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||target.username||target.password||target.hash)
    throw new Error('Managed Selenium policy is qualified only for an explicitly selected HTTP IPv4 loopback origin')
  if(process.env.APPRAISE_NATIVE_ALLOW_MUTATIONS==='true')
    throw new Error('Managed Selenium mutation permissions are not yet qualified')
  if(configuration.reviewedCustom)
    throw new Error('Managed Selenium policy does not admit unrestricted reviewed custom driver Actions')
  const origin=target.origin
  const violations=[]
  const pending=new Set()
  const upstreams=new Set()
  let armed=false,nativeAllowed=0,proxiedAllowed=0,unscopedDenied=0,domain,browsingContext,subscription,intercept
  const debugEnabled=process.env.APPRAISE_NATIVE_POLICY_DEBUG==='1'
  const debugTrace=[]
  const debug=(name,fields={})=>{if(debugEnabled&&debugTrace.length<40)debugTrace.push({name,...fields})}
  const policyError=message=>new Error(message+(debugEnabled?' [native-policy '+JSON.stringify(debugTrace).slice(0,3000)+']':''))
  const violate=reason=>{if(armed&&violations.length<100)violations.push(reason);debug('violation',{armed,reason})}
  // Defense in depth: all owned browser HTTP connections, including a service
  // worker or a channel without a browsing context, must pass this loopback
  // forwarder. No TLS interception, CONNECT, upgrade or raw user paths.
  const proxy=http.createServer((request,response)=>{
    if(!allowedRequest(origin,request.method,request.url)||Number(request.headers['content-length']??0)!==0||request.headers['transfer-encoding']){
      let loopback=false
      try{loopback=new URL(request.url).hostname==='127.0.0.1'}catch{}
      if(loopback)violate(explain(origin,request.method,request.url))
      else {unscopedDenied++;debug('unscoped-wire-denied',{count:unscopedDenied})}
      response.writeHead(403,{'Content-Type':'text/plain','Connection':'close'}).end('Managed native policy denied this request')
      return
    }
    const url=new URL(request.url)
    if(armed)proxiedAllowed++
    debug('proxy-read',{armed,method:request.method,count:proxiedAllowed})
    const headers={...filteredHeaders(request.headers),host:target.host}
    const upstream=http.request({hostname:'127.0.0.1',port:Number(target.port),method:request.method,path:url.pathname+url.search,headers,agent:false},remote=>{
      response.writeHead(remote.statusCode,remote.statusMessage,filteredHeaders(remote.headers))
      remote.on('error',()=>response.destroy());remote.on('aborted',()=>response.destroy())
      remote.pipe(response)
    })
    upstreams.add(upstream)
    upstream.once('close',()=>upstreams.delete(upstream))
    upstream.on('error',()=>{if(!response.headersSent)response.writeHead(502);response.end()})
    request.on('aborted',()=>upstream.destroy())
    response.on('close',()=>{if(!response.writableFinished)upstream.destroy()})
    upstream.setTimeout(20000,()=>upstream.destroy())
    upstream.end()
  })
  const denySocket=(request,socket)=>{
    const loopback=(request.url??'').split(':')[0]==='127.0.0.1'||String(request.url??'').startsWith('http://127.0.0.1:')||String(request.url??'').startsWith('ws://127.0.0.1:')
    debug('proxy-tunnel',{method:request.method,selected:request.url===target.host,loopback})
    // Chrome may attempt browser-internal, non-loopback CONNECT telemetry
    // independently of the page. Always deny it on the wire. Attribute an
    // error to the case only when the page's native event or loopback target
    // identifies the attempt; do not invent a page action for background traffic.
    if(loopback)violate('Managed native policy denied a CONNECT or WebSocket upgrade')
    else {unscopedDenied++;debug('unscoped-wire-denied',{count:unscopedDenied})}
    socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n')
  }
  proxy.on('connect',denySocket);proxy.on('upgrade',denySocket)
  proxy.on('clientError',(_error,socket)=>socket.destroy())
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve)})
  const port=proxy.address().port
  options.enableBidi()
  options.addArguments('--proxy-server=http://127.0.0.1:'+port,'--proxy-bypass-list=<-loopback>',
    '--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1')
  const check=async()=>{
    const deadline=Date.now()+2000
    while(pending.size){
      const remaining=deadline-Date.now()
      if(remaining<=0)throw new Error('Managed native network decisions did not complete')
      let timer
      try{
        await Promise.race([Promise.allSettled([...pending]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Managed native network decisions did not complete')),remaining)})])
      }finally{clearTimeout(timer)}
    }
    if(violations.length)throw policyError(violations[0])
  }
  return {
    async attach(driver){
      const {Network}=require('selenium-webdriver/bidi/generated/network')
      const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
      domain=await Network.create(driver)
      browsingContext=await BrowsingContext.create(driver)
      // Native protocol revisions may add optional metadata. Validate only the
      // actual guard-critical wire fields rather than trusting a broader generated record.
      subscription=await domain.addCallback({method:'network.beforeRequestSent'},event=>{
        const request=event?.request
        if(!request||typeof request.request!=='string'||typeof request.url!=='string'||typeof request.method!=='string'||typeof event.isBlocked!=='boolean'){
          violate('Managed native browser emitted an invalid request decision event')
          if(event?.isBlocked===true&&typeof request?.request==='string')void domain.failRequest({request:request.request}).catch(()=>undefined)
          return
        }
        const allowed=allowedRequest(origin,request.method,request.url)
        debug('browser-request',{blocked:event.isBlocked,allowed,method:request.method,matchingIntercept:Array.isArray(event.intercepts)&&event.intercepts.includes(intercept)})
        if(!event.isBlocked){
          if(!allowed)violate(explain(origin,request.method,request.url))
          return
        }
        const work=Promise.resolve().then(async()=>{
          if(!intercept||!Array.isArray(event.intercepts)||!event.intercepts.includes(intercept)){
            violate('Managed native browser request had no matching interception decision')
            await domain.failRequest({request:request.request});return
          }
          if(!allowed){
            violate(explain(origin,request.method,request.url))
            await domain.failRequest({request:request.request});return
          }
          nativeAllowed++
          await domain.continueRequest({request:request.request})
        }).catch(async(error)=>{
          debug('decision-error',{name:String(error?.name??'unknown')})
          violate('Managed native browser request decision failed')
          try{await domain.failRequest({request:request.request})}catch{}
        })
        pending.add(work)
        work.finally(()=>pending.delete(work))
      })
      const result=await domain.addIntercept({phases:['beforeRequestSent']})
      intercept=result.intercept
      if(typeof intercept!=='string'||!intercept)throw new Error('Managed Selenium browser interception was not installed')
      armed=true
      debug('interceptor-ready')
    },
    async navigate(driver,url){
      // Classic ChromeDriver navigation can hold the command queue while a
      // BiDi interception awaits continueRequest. Use the same native BiDi
      // session for managed navigation and its request decisions.
      let timer
      try{
        const context=await driver.getWindowHandle()
        await Promise.race([
          browsingContext.navigate({context,url,wait:'complete'}),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Managed native navigation timed out')),15000)})
        ])
      }finally{clearTimeout(timer)}
      await check()
    },
    check,
    async finish(){
      // Delay only the managed policy's terminal check so immediate asynchronous
      // requests caused by the last action have a decision before test success.
      await sleep(300)
      await check()
      if(!nativeAllowed||!proxiedAllowed)throw policyError('Managed native policy lacks actual browser and proxy read evidence')
    },
    async close(){
      // The native driver is already being quit or failed to start. Destroy only
      // this case's owned forwarding sockets; never touch another process.
      for(const request of upstreams)request.destroy()
      proxy.closeAllConnections()
      await new Promise(resolve=>proxy.close(()=>resolve()))
    },
  }
}
module.exports={createManagedPolicy}
`
