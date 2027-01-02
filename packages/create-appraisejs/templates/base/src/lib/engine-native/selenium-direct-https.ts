/** Independent trusted HTTPS request/response fulfillment for native WebDriver.
 * Unlike the owned TLS relay, this transport never possesses a server key and
 * never claims that Chromium established end-to-end TLS to the target. */
export const seleniumDirectHttpsSource = `// APPRAISE_NATIVE_SELENIUM_DIRECT_HTTPS_V1
const http=require('node:http')
const https=require('node:https')
const tls=require('node:tls')
const net=require('node:net')
const dns=require('node:dns/promises')
const fs=require('node:fs')
const path=require('node:path')
const {createHash,X509Certificate,randomUUID}=require('node:crypto')
const {setTimeout:sleep}=require('node:timers/promises')
const {beginActivation,endActivation,activationAccepts,drainActivation}=require('./mutation-activation.cjs')
const hash=bytes=>createHash('sha256').update(bytes).digest()
const MAX_BODY=2048,MAX_RESPONSE=2*1024*1024,MAX_TOTAL=16*1024*1024,MAX_REQUESTS=128
const failure=()=>Error('Direct HTTPS authorization or trusted certificate configuration unavailable')
function trustConfiguration(){
  const file=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE
  let roots,trustMode
  if(file){
    let fd
    try{
      if(process.platform!=='linux'||typeof process.getuid!=='function'||!path.isAbsolute(file)||file.length>512||[...file].some(c=>c.charCodeAt(0)<32)||fs.realpathSync(file)!==file)throw failure()
      const dir=fs.lstatSync(path.dirname(file))
      if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o077)!==0)throw failure()
      fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
      const stat=fs.fstatSync(fd)
      if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.size<1||stat.size>262144)throw failure()
      const pem=fs.readFileSync(fd,'utf8')
      roots=pem.match(/-----BEGIN CERTIFICATE-----[\\s\\S]*?-----END CERTIFICATE-----/g)
      if(!roots?.length||roots.length>32||pem.replace(/-----BEGIN CERTIFICATE-----[\\s\\S]*?-----END CERTIFICATE-----/g,'').trim()||roots.some(value=>!new X509Certificate(value).ca))throw failure()
      trustMode='custom-public-ca'
    }catch{throw failure()}finally{if(fd!==undefined)fs.closeSync(fd)}
  }else{
    roots=[...tls.rootCertificates];trustMode='node-builtin-ca'
  }
  if(!roots?.length)throw failure()
  const directTrustHash='sha256:'+hash(Buffer.concat([Buffer.from('appraise-native-direct-https-ca-v1\\n','utf8'),...roots.map(value=>hash(new X509Certificate(value).raw))])).toString('hex')
  if(process.env.APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH!==directTrustHash)throw failure()
  return {ca:roots,directTrustHash,directTrustMode:trustMode}
}
const publicIPv4=address=>{
  if(!net.isIPv4(address))return false
  const [a,b,c]=address.split('.').map(Number)
  return a>0&&a<224&&a!==10&&a!==127&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===2||b===88&&c===99))&&!(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113)
}
async function pinnedTarget(target,trust){
  if(target.protocol!=='https:'||target.username||target.password||target.search||target.hash||
    !/^[a-z0-9.-]{1,253}$/.test(target.hostname)||target.hostname.startsWith('.')||target.hostname.endsWith('.')||target.hostname.includes('..'))throw failure()
  const host=target.hostname,port=Number(target.port||443)
  const ownedLoopback=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK
  if(host==='127.0.0.1'){if(ownedLoopback!=='1'||trust.directTrustMode!=='custom-public-ca'||!target.port)throw failure();return {host,port,address:host}}
  if(ownedLoopback)throw failure()
  // Pin validated public IPv4 for the whole case; no private/metadata,
  // mixed private DNS answers, DNS rebinding or ambient upstream proxy.
  if(net.isIP(host)){if(!publicIPv4(host))throw failure();return {host,port,address:host}}
  const addresses=await dns.lookup(host,{all:true,verbatim:true})
  if(!addresses.length||addresses.some(value=>value.family!==4||!publicIPv4(value.address)))throw failure()
  return {host,port,address:addresses[0].address}
}
const requestHeaders=(request,origin,method)=>{
  if(!Array.isArray(request.headers)||!Array.isArray(request.cookies)||request.cookies.length||request.headers.length>128)throw failure()
  const headers={}
  const safe=new Set(['accept','accept-language','user-agent','content-type','origin','referer','cache-control','pragma','dnt','priority','sec-gpc','upgrade-insecure-requests'])
  const ignored=new Set(['host','content-length','accept-encoding','connection','proxy-connection'])
  for(const entry of request.headers){
    const name=String(entry.name??'').toLowerCase(),value=entry.value?.value
    if(entry.value?.type!=='string'||typeof value!=='string'||value.length>4096||[...value].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127))throw failure()
    if(ignored.has(name)||name.startsWith('sec-fetch-')||name.startsWith('sec-ch-ua'))continue
    if(!safe.has(name)||Object.hasOwn(headers,name))throw failure()
    if(name==='origin'&&value!==origin)throw failure()
    if(name==='referer'&&new URL(value).origin!==origin)throw failure()
    headers[name]=value
  }
  if(method!=='POST'&&headers['content-type'])throw failure()
  return {...headers,'accept-encoding':'identity'}
}
const hopHeaders=new Set(['connection','proxy-connection','proxy-authenticate','proxy-authorization','keep-alive','te','trailer','transfer-encoding','upgrade','content-length'])
function boundedResponseHeaders(response,method,body,raw=response.rawHeaders){
  const result=[]
  let total=0
  if(!Array.isArray(raw)||raw.length%2||raw.length>256)throw failure()
  const connection=String(response.headers.connection??'').toLowerCase().split(',').map(x=>x.trim())
  for(let i=0;i<raw.length;i+=2){
    const name=raw[i].toLowerCase(),value=raw[i+1]
    total+=name.length+value.length
    if(total>16384||name==='set-cookie'||name==='set-cookie2'||name==='location'||name==='refresh'||name==='content-encoding'&&value.toLowerCase()!=='identity')throw failure()
    if(hopHeaders.has(name)||connection.includes(name))continue
    result.push({name,value:{type:'string',value}})
  }
  const length=method==='HEAD'?String(response.headers['content-length']??'0'):String(body.length)
  if(!/^[0-9]{1,16}$/.test(length))throw failure()
  result.push({name:'content-length',value:{type:'string',value:length}})
  return result
}
async function createDirectHttpsPolicy(target,options,configuration,guard){
  if(process.env.APPRAISE_NATIVE_POLICY!=='1'||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY!=='authorized-request-v1'||
    configuration.credentialProtected||configuration.reviewedCustom||process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||
    process.env.APPRAISE_NATIVE_ALLOW_MUTATIONS==='true'||process.env.SELENIUM_REMOTE_URL||!process.env.CHROME_BIN||!process.env.CHROMEDRIVER_PATH||
    process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH)
    throw failure()
  const trust=trustConfiguration(),deployment=await pinnedTarget(target,trust)
  const origin=target.origin,signal=configuration.signal,permission=guard.permission
  const sessionMode=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY
  if(sessionMode!==undefined&&sessionMode!=='ephemeral-exact-origin-cookie-v1')throw failure()
  const session=sessionMode?require('./direct-session.cjs').createDirectSession({origin}):null
  let serial=Promise.resolve()
  const checkSessionExposure=(...values)=>{if(session)for(const value of values)session.assertNoExposedCookie(value)}
  const pending=new Set(),sockets=new Set(),upstreams=new Set()
  const seen=new Set(),violations=[]
  let domain,contextApi,topContext,intercept,collector,currentStep,cdpSocket,cdpListener,cdpClosed
  const navigations=new Map()
  let navigationEpoch=0,lastActivity=performance.now(),stepObservation=null
  const activity=()=>{lastActivity=performance.now()}
  let finishing=false
  let armed=false,wireDenials=0,directAuthorizedReadRequests=0,directAuthorizedMutationRequests=0,
    directUpstreamReadAttempts=0,directUpstreamMutationAttempts=0,directFulfilledResponses=0,
    directResponseBytes=0,tlsVerifiedRequests=0,tlsRejectedRequests=0,
    permissionRequests=0,permissionApprovals=0,permissionConsumes=0,permissionViolations=0
  const permissionRequestIds=[],permissionConsumedIds=[]
  const violate=(phase='browser wire or context')=>{if(armed&&violations.length<128)violations.push('Direct HTTPS denied during '+phase)}
  const denyPermission=phase=>{permissionViolations++;if(currentStep)currentStep.invalid=true;violate(phase)}
  const attributeWireDenial=(raw,kind)=>{
    let authority
    try{authority=new URL(raw.includes('://')?raw:'https://'+raw).host}catch{}
    // Chromium may speculatively attempt CONNECT to the selected origin
    // before BiDi's request event. Every such socket stays denied; it is not
    // evidence of a page Action. Actual browser plaintext/upgrade dispatch
    // and a different loopback authority are separately scoped violations.
    if(armed&&authority&&(authority===target.host||authority.startsWith('127.0.0.1:'))&&
      (authority!==target.host||kind!=='CONNECT'))violate('browser wire '+(kind==='CONNECT'?'other origin':'unsupported channel'))
  }
  const denySocket=(request,socket)=>{
    wireDenials++;attributeWireDenial(String(request.url??''),request.method==='CONNECT'?'CONNECT':'UPGRADE');sockets.add(socket)
    socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>socket.destroy())
    socket.setTimeout(2000,()=>socket.destroy())
    socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n')
  }
  const proxy=http.createServer((request,response)=>{
    wireDenials++;attributeWireDenial(String(request.url??''),'HTTP');request.on('error',()=>response.destroy());response.on('error',()=>request.destroy());request.resume()
    response.writeHead(403,{'Connection':'close','Content-Length':'0'}).end()
  })
  proxy.on('connection',socket=>socket.on('error',()=>socket.destroy()))
  proxy.on('connect',denySocket);proxy.on('upgrade',denySocket);proxy.on('clientError',(_,socket)=>socket.destroy())
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve)})
  options.enableBidi()
  // Classic ChromeDriver element commands must not hold the command queue
  // waiting for a navigation whose intercepted response still needs BiDi.
  // Managed navigation completion is established below by native load +
  // exact independently verified response fulfillment, not by this strategy.
  options.setPageLoadStrategy('none')
  options.addArguments('--proxy-server=http://127.0.0.1:'+proxy.address().port,'--proxy-bypass-list=<-loopback>','--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1')
  const check=async()=>{
    const deadline=Date.now()+(permission?permission.waitMs+18000:18000)
    while(pending.size){
      signal?.throwIfAborted()
      const remaining=deadline-Date.now();if(remaining<=0)throw failure()
      let timer
      try{await Promise.race([Promise.allSettled([...pending]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(failure()),remaining)})])}
      finally{clearTimeout(timer)}
    }
    if(violations.length)throw Error(violations[0])
  }
  const exactUrl=raw=>{
    try{const url=new URL(raw);return url.origin===origin&&!url.username&&!url.password&&!url.hash&&url.href.length<=4096&&!url.pathname.startsWith('//')?url:null}catch{return null}
  }
  const navigateEvent=(event,kind)=>{
    if(event?.context!==topContext)return
    if(typeof event.navigation!=='string'||!exactUrl(event.url)){violate('invalid native navigation event');return}
    let state=navigations.get(event.navigation)
    if(!state){
      if(kind==='load'||navigations.size>=MAX_REQUESTS){violate('unmatched native navigation event');return}
      state={started:false,requested:false,fulfilled:false,loaded:false,url:event.url}
      navigations.set(event.navigation,state);navigationEpoch++
    }
    if(state.url!==event.url){violate('mismatched native navigation URL');return}
    if(kind==='start'){if(state.started){violate('duplicate native navigation event');return}state.started=true}
    if(kind==='request'){if(state.requested){violate('duplicate native navigation request');return}state.requested=true}
    if(kind==='load'){if(state.loaded){violate('duplicate native load event');return}state.loaded=true}
    activity()
  }
  const navigationFulfilled=(event,url)=>{
    if(typeof event.navigation!=='string')return
    const state=navigations.get(event.navigation)
    if(!state||!state.requested||state.fulfilled||state.url!==url.href){violate('unmatched verified navigation response');return}
    state.fulfilled=true;activity()
  }
  const unfinishedNavigation=()=>[...navigations.values()].some(state=>!state.started||!state.requested||!state.fulfilled||!state.loaded)
  const lookup=(hostname,options,callback)=>{
    if(hostname!==deployment.host)return callback(failure())
    if(options?.all)return callback(null,[{address:deployment.address,family:4}])
    callback(null,deployment.address,4)
  }
  async function forward(url,method,headers,body,activeStep){
    if(!session)return forwardNow(url,method,headers,body,activeStep)
    const work=serial.then(()=>forwardNow(url,method,headers,body,activeStep))
    serial=work.catch(()=>{session.close()})
    return work
  }
  async function forwardNow(url,method,headers,body,activeStep){
    if(session&&violations.length)throw failure()
    signal?.throwIfAborted()
    if(activeStep&&(activeStep.invalid||currentStep!==activeStep))throw failure()
    if(directUpstreamReadAttempts+directUpstreamMutationAttempts>=MAX_REQUESTS)throw failure()
    if(method==='POST')directUpstreamMutationAttempts++;else directUpstreamReadAttempts++
    const cookie=session?.prepareRequest(url.href,{headers,body})
    const agent=new https.Agent({keepAlive:false,maxSockets:1,ca:trust.ca,rejectUnauthorized:true})
    try{return await new Promise((resolve,reject)=>{
      let request
      const fail=()=>reject(failure())
      try{
        request=https.request({hostname:deployment.host,port:deployment.port,family:4,lookup,agent,ca:trust.ca,rejectUnauthorized:true,
          minVersion:'TLSv1.2',method,path:url.pathname+url.search,headers:{...headers,...(cookie?{cookie}:{}),host:target.host,...(method==='POST'?{'content-length':String(body.length)}:{})},maxHeaderSize:16384,signal},response=>{
          const socket=response.socket
          if(!socket?.encrypted||!socket.authorized||socket.remoteAddress!==deployment.address||socket.remotePort!==deployment.port){
            tlsRejectedRequests++;response.destroy();fail();return
          }
          tlsVerifiedRequests++
          if(!Number.isInteger(response.statusCode)||response.statusCode<200||response.statusCode>599||response.statusCode>=300&&response.statusCode<400||
            (!session&&response.headers['set-cookie'])||response.headers['set-cookie2']||response.headers.location||response.headers.refresh||
            response.headers['content-encoding']&&String(response.headers['content-encoding']).toLowerCase()!=='identity'){
            response.destroy();fail();return
          }
          let total=0;const pieces=[]
          response.on('data',part=>{total+=part.length;if(total>MAX_RESPONSE||directResponseBytes+total>MAX_TOTAL){response.destroy();fail()}else pieces.push(part)})
          response.on('error',fail);response.on('aborted',fail)
          response.on('end',()=>{
            try{
              if(signal?.aborted||activeStep&&(activeStep.invalid||currentStep!==activeStep)||total>MAX_RESPONSE||directResponseBytes+total>MAX_TOTAL||!response.complete)throw failure()
              const bytes=Buffer.concat(pieces)
              const prepared=session?.prepareResponse({url:url.href,statusCode:response.statusCode,rawHeaders:response.rawHeaders,body:bytes})
              const responseHeaders=boundedResponseHeaders(response,method,bytes,prepared?.rawHeaders)
              prepared?.commit()
              directResponseBytes+=bytes.length
              resolve({statusCode:response.statusCode,headers:responseHeaders,body:{type:'base64',value:bytes.toString('base64')}})
            }catch{fail()}
          })
        })
      }catch{fail();return}
      upstreams.add(request);request.once('close',()=>upstreams.delete(request))
      request.on('error',()=>{if(!signal?.aborted)tlsRejectedRequests++;fail()})
      request.setTimeout(12000,()=>request.destroy())
      request.end(body)
    })}finally{agent.destroy()}
  }
  async function waitNavigation(settleMs=0){
    const until=performance.now()+15000
    for(;;){
      signal?.throwIfAborted();await check()
      if(!unfinishedNavigation()&&performance.now()-lastActivity>=settleMs){
        if(!navigationEpoch)return
        const epoch=navigationEpoch
        const tree=await contextApi.getTree({root:topContext,maxDepth:0})
        const actual=tree?.contexts?.find(item=>item.context===topContext)?.url
        const latest=[...navigations.values()].at(-1)
        await check()
        if(epoch===navigationEpoch&&!unfinishedNavigation()&&latest&&exactUrl(actual)&&actual===latest.url)return
      }
      if(performance.now()>=until)throw failure()
      await sleep(20,undefined,{signal})
    }
  }
  async function mutation(event,request,url,headers,receivedWall,receivedMono){
    const step=currentStep
    if(!permission||permissionRequests>0||!step?.eligible||step.invalid||step.claimed||event.context!==step.context||event.navigation!==null||
      event.redirectCount!==0||request.method!=='POST'||signal?.aborted||!activationAccepts(step,event,receivedWall,receivedMono))throw failure()
    const exactPath=guard.requestPath(url),type=String(headers['content-type']??'').split(';')[0].trim().toLowerCase()
    if(exactPath===undefined||!Number.isSafeInteger(request.bodySize)||request.bodySize<0||request.bodySize>MAX_BODY||
      !['','application/json','text/plain','application/x-www-form-urlencoded'].includes(type)||!type&&request.bodySize>0)throw failure()
    step.claimed=true
    let body=Buffer.alloc(0)
    if(request.bodySize){
      if(!collector)throw failure()
      const data=await domain.getData({dataType:'request',collector,request:request.request,disown:true})
      if(data?.bytes?.type==='string')body=Buffer.from(data.bytes.value,'utf8')
      else if(data?.bytes?.type==='base64')body=Buffer.from(data.bytes.value,'base64')
      else throw failure()
    }
    if(body.length!==request.bodySize||step.invalid||currentStep!==step||signal?.aborted)throw failure()
    checkSessionExposure(url.href,JSON.stringify(headers),body)
    permissionRequests++
    const requestId=randomUUID();permissionRequestIds.push(requestId)
    if(!await guard.askPermission(permission,{requestId,caseId:configuration.caseId,stepId:step.id,origin,method:'POST',path:exactPath},signal)||
      step.invalid||currentStep!==step||signal?.aborted)throw failure()
    permissionApprovals++;directAuthorizedMutationRequests++
    const result=await forward(url,'POST',headers,body,step)
    // The independent authenticated upstream response, not a browser continue
    // event and not the UI decision, establishes actual one-use dispatch.
    permissionConsumes++;permissionConsumedIds.push(requestId)
    return result
  }
  async function attachUnsupportedChannelObserver(driver){
    // BiDi does not expose every WebSocket/worker attempt. Use the pinned
    // Selenium native CDP connection solely to observe unsupported channels;
    // it does not continue, dispatch, or authorize any browser request.
    const connection=await driver.createCDPConnection('page')
    cdpSocket=connection?._wsConnection
    if(!cdpSocket||typeof cdpSocket.on!=='function'||typeof connection.send!=='function')throw failure()
    const selected=value=>{try{return typeof value==='string'&&new URL(value).origin===origin}catch{return false}}
    cdpListener=message=>{
      try{
        if(Buffer.byteLength(message)>4*1024*1024){violate('native channel observation bound');return}
        const event=JSON.parse(message.toString()),params=event.params??{}
        if(event.method==='Network.webSocketCreated'||event.method==='Network.webTransportCreated')violate('unsupported native browser socket')
        if(event.method==='ServiceWorker.workerRegistrationUpdated'&&params.registrations?.some(item=>!item.isDeleted&&selected(item.scopeURL)))violate('unsupported native service worker registration')
        if(event.method==='ServiceWorker.workerVersionUpdated'&&params.versions?.some(item=>selected(item.scriptURL)))violate('unsupported native service worker')
        if(event.method==='Target.targetCreated'&&['worker','shared_worker','service_worker'].includes(params.targetInfo?.type)&&selected(params.targetInfo?.url))violate('unsupported native worker context')
      }catch{violate('invalid native channel observation')}
    }
    cdpClosed=()=>{if(!finishing&&!signal?.aborted)violate('native channel observation disconnected')}
    cdpSocket.on('message',cdpListener);cdpSocket.on('close',cdpClosed)
    for(const [method,params] of [['Network.enable',{}],['ServiceWorker.enable',{}],['Target.setDiscoverTargets',{discover:true}]]){
      const reply=await connection.send(method,params)
      if(!reply||reply.error||!reply.result)throw failure()
    }
  }
  return {
    permissionMode:permission?'per-request-v1':null,
    async attach(driver){
      const {Network}=require('selenium-webdriver/bidi/generated/network')
      const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
      domain=await Network.create(driver);contextApi=await BrowsingContext.create(driver);topContext=await driver.getWindowHandle()
      await attachUnsupportedChannelObserver(driver)
      await domain.setCacheBehavior({cacheBehavior:'bypass'})
      if(permission){
        try{const data=await domain.addDataCollector({dataTypes:['request'],maxEncodedDataSize:MAX_BODY,collectorType:'blob'});collector=data?.collector}catch{}
      }
      await contextApi.addCallback({method:'browsingContext.navigationStarted'},event=>navigateEvent(event,'start'))
      await contextApi.addCallback({method:'browsingContext.load'},event=>navigateEvent(event,'load'))
      const navigationFailed=event=>{if(event?.context===topContext&&typeof event.navigation==='string')violate('native navigation failure')}
      await contextApi.addCallback({method:'browsingContext.navigationAborted'},navigationFailed)
      await contextApi.addCallback({method:'browsingContext.navigationFailed'},navigationFailed)
      await domain.addCallback({method:'network.beforeRequestSent'},event=>{
        const request=event?.request
        if(!request||typeof request.request!=='string'||typeof request.url!=='string'||typeof request.method!=='string'||typeof event.isBlocked!=='boolean'){violate('invalid native request event');return}
        if(!event.isBlocked){if(!seen.has(request.request)&&event.context===topContext&&/^(?:https?|wss?):/i.test(request.url))violate('unintercepted native network request');return}
        activity()
        if(event.context===topContext&&typeof event.navigation==='string')navigateEvent({...event,url:request.url},'request')
        const receivedWall=Date.now(),receivedMono=performance.now()
        let phase='request interception'
        const work=Promise.resolve().then(async()=>{
          const url=exactUrl(request.url)
          if(!intercept||!event.intercepts?.includes(intercept)||event.context!==topContext||!url||event.redirectCount!==0||
            seen.has(request.request)||seen.size>=MAX_REQUESTS||signal?.aborted)throw failure()
          seen.add(request.request)
          phase='request header admission'
          const headers=requestHeaders(request,origin,request.method)
          checkSessionExposure(url.href,JSON.stringify(headers))
          let result
          if(request.method==='GET'||request.method==='HEAD'){
            if(request.bodySize!==0&&request.bodySize!==null)throw failure()
            directAuthorizedReadRequests++
            phase='verified upstream response'
            result=await forward(url,request.method,headers,Buffer.alloc(0))
          }else {phase='reviewed mutation authorization or upstream response';result=await mutation(event,request,url,headers,receivedWall,receivedMono)}
          signal?.throwIfAborted()
          phase='native response fulfillment'
          await domain.provideResponse({request:request.request,...result})
          directFulfilledResponses++;navigationFulfilled(event,url);activity()
        }).catch(async()=>{
          session?.close()
          if(request.method==='POST'&&permission)denyPermission(phase);else violate(phase)
          try{await domain.failRequest({request:request.request})}catch{}
        })
        pending.add(work);work.finally(()=>pending.delete(work))
      })
      const data=await domain.addIntercept({phases:['beforeRequestSent']})
      intercept=data.intercept
      if(typeof intercept!=='string'||!intercept)throw failure()
      armed=true
    },
    async navigate(driver,url){
      let timer
      if(!exactUrl(url))throw failure()
      try{
        await Promise.race([contextApi.navigate({context:await driver.getWindowHandle(),url,wait:'complete'}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(failure()),15000)})])
      }finally{clearTimeout(timer)}
      await waitNavigation()
    },
    async currentUrl(driver){
      await waitNavigation()
      const tree=await contextApi.getTree({root:topContext,maxDepth:0})
      const value=tree?.contexts?.find(item=>item.context===topContext)?.url
      if(typeof value!=='string')throw failure()
      return value
    },
    async beginStep(identity,eligible,driver,operationId){
      if(stepObservation||currentStep||identity.caseId!==configuration.caseId)throw failure()
      await waitNavigation(40)
      stepObservation={epoch:navigationEpoch,eligible,observation:typeof operationId==='string'&&(/(?:assert|wait)/.test(operationId))}
      if(!permission)return
      if(!eligible){currentStep={id:identity.stepId,eligible:false};return}
      const handle=await driver.getWindowHandle(),top=await driver.executeScript(()=>window===window.top)
      currentStep={id:identity.stepId,eligible:top&&handle===topContext,context:handle,claimed:false,invalid:false}
    },
    beginActivation(context){
      if(!permission||context!==topContext||signal?.aborted)throw failure()
      beginActivation(currentStep,context)
    },
    endActivation(context,completed){
      if(!endActivation(currentStep,context,completed))denyPermission('trusted pointer activation failed')
    },
    async endStep(){
      if(!stepObservation)throw failure()
      try{
        if(permission)await drainActivation(currentStep,signal,()=>!!violations.length)
        await waitNavigation(stepObservation.eligible?100:0)
        if(stepObservation.observation&&stepObservation.epoch!==navigationEpoch)throw failure()
      }finally{if(currentStep)currentStep.invalid=true;currentStep=null;stepObservation=null}
    },
    check,
    async finish(){
      await sleep(300,undefined,{signal});await waitNavigation()
      const attempts=directUpstreamReadAttempts+directUpstreamMutationAttempts
      if(directAuthorizedReadRequests!==directUpstreamReadAttempts||directAuthorizedMutationRequests!==directUpstreamMutationAttempts||
        directFulfilledResponses!==attempts||tlsVerifiedRequests!==attempts||tlsRejectedRequests||
        permission&&(permissionRequests!==permissionApprovals||permissionApprovals!==permissionConsumes||permissionConsumes!==directUpstreamMutationAttempts||permissionViolations))throw failure()
      const sessionReceipt=session?.receipt()
      if(sessionReceipt&&(sessionReceipt.directSessionAcceptedCookies!==1||sessionReceipt.directSessionStrippedCookieResponses!==1||sessionReceipt.directSessionCookieRequests<1||sessionReceipt.directSessionCookieRequests>attempts-1||sessionReceipt.directSessionRejectedCookies!==0))throw failure()
      finishing=true
      return {scope:session?(permission?'https-direct-session-authorized-per-request-v1':'https-direct-session-authorized-read-v1'):(permission?'https-direct-authorized-per-request-v1':'https-direct-authorized-read-v1'),
        ...(sessionReceipt??{}),
        mutationAllowed:!!permission,continuedReadRequests:0,continuedMutationRequests:0,proxiedReadAttempts:0,proxiedMutationAttempts:0,
        deniedRequests:0,unscopedWireDenials:wireDenials,directTrustHash:trust.directTrustHash,directTrustMode:trust.directTrustMode,
        directAuthorizedReadRequests,directAuthorizedMutationRequests,directUpstreamReadAttempts,directUpstreamMutationAttempts,
        directFulfilledResponses,directResponseBytes,directDroppedCookieResponses:0,tlsVerifiedRequests,tlsRejectedRequests,
        ...(permission?{permissionMode:'per-request-v1',permissionRequests,permissionApprovals,permissionConsumes,permissionViolations,permissionRequestIds,permissionConsumedIds}:{})}
    },
    async close(){
      session?.close()
      if(cdpSocket){if(cdpListener)cdpSocket.off('message',cdpListener);if(cdpClosed)cdpSocket.off('close',cdpClosed)}
      for(const request of upstreams)request.destroy()
      for(const socket of sockets)socket.destroy()
      proxy.closeAllConnections();await new Promise(resolve=>proxy.close(()=>resolve()))
    }
  }
}
module.exports={createDirectHttpsPolicy}
`
