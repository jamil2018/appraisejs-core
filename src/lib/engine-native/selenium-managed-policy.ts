/** Optional managed-only native HTTP or explicitly owned HTTPS qualification policy. Exact source is retained in exported
 * artifacts, but no policy is installed without the explicit supervisor flag. */
export const seleniumManagedPolicySource = `// APPRAISE_NATIVE_SELENIUM_POLICY_V1
const http=require('node:http')
const {ownedHttpsConfiguration,createOwnedHttpsRelay}=require('./owned-https.cjs')
const net=require('node:net')
const fs=require('node:fs')
const path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const GRANT_HEADER='x-appraise-native-permission-grant'
const MAX_WRITE_BYTES=2048
// Preserve the existing native initiation bound; only callback delivery can
// drain longer. Neither clock nor activation markers come from page script.
const ACTIVATION_TAIL_MS=50
const ACTIVATION_DELIVERY_DRAIN_MS=500
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const reserved=name=>name.toLowerCase().startsWith('x-appraise-native-permission-')
const requestPath=url=>{
  if(!/^[/][A-Za-z0-9._/-]{0,160}$/.test(url.pathname)||url.pathname.includes('//')||url.search.length>301)return
  const pairs=[...url.searchParams]
  if(pairs.length>12)return
  for(const [key,value] of pairs){
    if(!/^[A-Za-z][A-Za-z0-9_.-]{0,40}$/.test(key)||!/^[-A-Za-z0-9_. ]{0,64}$/.test(value)||/(?:auth|token|secret|pass|key|session|credential|cookie|email)/i.test(key))return
  }
  return url.pathname+url.search
}
const sameOrigin=(origin,raw)=>{
  try{const url=new URL(raw);return ['http:','https:'].includes(url.protocol)&&url.origin===origin&&!url.username&&!url.password&&!url.hash}catch{return false}
}
function permissionConfiguration(mode,configuration){
  const permissionMode=process.env.APPRAISE_NATIVE_PERMISSION_MODE
  if(!permissionMode)return null
  const socketPath=process.env.APPRAISE_NATIVE_PERMISSION_SOCKET,token=process.env.APPRAISE_NATIVE_PERMISSION_TOKEN
  if(mode!=='1'||permissionMode!=='per-request-v1'||process.env.APPRAISE_ALLOW_CHANGES!=='true'||!configuration.caseId||
    typeof socketPath!=='string'||!path.isAbsolute(socketPath)||socketPath.length>107||[...socketPath].some(c=>c.charCodeAt(0)<32)||
    typeof token!=='string'||! /^[a-f0-9]{64}$/.test(token)||
    process.env.SELENIUM_REMOTE_URL||!process.env.CHROMEDRIVER_PATH)
    throw Error('Invalid managed Selenium per-request permission configuration')
  const waitMs=Number(process.env.APPRAISE_NATIVE_PERMISSION_WAIT_MS??2000)
  if(!Number.isInteger(waitMs)||waitMs<200||waitMs>600000)throw Error('Invalid managed native permission wait bound')
  try{if(!fs.lstatSync(socketPath).isSocket())throw Error()}catch{throw Error('Invalid private native permission socket')}
  return {socketPath,token,waitMs}
}
function askPermission(configuration,request,signal){
  return new Promise(resolve=>{
    let finished=false,received=''
    const socket=net.createConnection({path:configuration.socketPath})
    const done=answer=>{
      if(finished)return;finished=true;clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      socket.destroy();resolve(answer)
    }
    const abort=()=>done(false)
    const timer=setTimeout(()=>done(false),configuration.waitMs)
    if(signal?.aborted)return done(false)
    signal?.addEventListener('abort',abort,{once:true})
    socket.setEncoding('utf8')
    socket.on('connect',()=>socket.write(JSON.stringify({version:1,token:configuration.token,...request})+'\\n'))
    socket.on('data',chunk=>{received+=chunk;if(Buffer.byteLength(received)>1024)done(false)})
    socket.on('error',()=>done(false))
    socket.on('end',()=>{
      try{
        if(!received.endsWith('\\n')||received.slice(0,-1).includes('\\n'))return done(false)
        const reply=JSON.parse(received)
        done(reply&&Object.keys(reply).length===3&&reply.version===1&&reply.requestId===request.requestId&&reply.answer==='ALLOWED')
      }catch{done(false)}
    })
    socket.on('close',()=>done(false))
  })
}
const {setTimeout:sleep}=require('node:timers/promises')
const safeMethods=new Set(['GET','HEAD'])
const hopHeaders=new Set(['connection','proxy-connection','proxy-authenticate','proxy-authorization','keep-alive','te','trailer','transfer-encoding','upgrade'])
function filteredHeaders(headers){
  const connection=String(headers.connection??'').toLowerCase().split(',').map(item=>item.trim())
  return Object.fromEntries(Object.entries(headers).filter(([key])=>!hopHeaders.has(key.toLowerCase())&&!connection.includes(key.toLowerCase())&&!reserved(key)))
}
function allowedRequest(origin,method,raw){
  try{
    const url=new URL(raw)
    return safeMethods.has(method)&&['http:','https:'].includes(url.protocol)&&url.origin===origin&&!url.username&&!url.password&&!url.hash
  }catch{return false}
}
function explain(origin,method,raw){
  if(!safeMethods.has(method))return 'Managed native policy denied a non-read HTTP method'
  try{if(new URL(raw).origin!==origin)return 'Managed native policy denied an external origin'}catch{}
  return 'Managed native policy denied an unsupported URL or channel'
}
async function createManagedPolicy(target,options,configuration={}){
  const mode=process.env.APPRAISE_NATIVE_POLICY
  const permission=permissionConfiguration(mode,configuration)
  const credentialMode=configuration.credentialProtected?process.env.APPRAISE_NATIVE_CREDENTIAL_MODE:null
  const credentialAuthPath=configuration.credentialSubmissionPath
  if(credentialAuthPath&&(!configuration.credentialProtected||credentialMode!=='brokered-http-loopback-v1'||!permission||
    typeof credentialAuthPath!=='string'||!/^[/][A-Za-z0-9._/-]{1,160}$/.test(credentialAuthPath)||credentialAuthPath.includes('//')||credentialAuthPath.split('/').some(segment=>segment==='.'||segment==='..')))
    throw Error('Invalid explicit native credential auth submission path')
  if(configuration.credentialProtected&&(mode!=='1'||(!credentialAuthPath&&permission)||!['isolated-dom-v1','brokered-http-loopback-v1'].includes(credentialMode)))
    throw Error('Invalid protected native credential policy')
  if(!configuration.credentialProtected&&process.env.APPRAISE_NATIVE_CREDENTIAL_MODE)
    throw Error('Credential runtime requires a protected artifact')
  const httpsRuntime=process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH
  if(!mode&&httpsRuntime)throw Error('Owned HTTPS relay requires managed policy')
  if(!mode)return {attach:async()=>{},navigate:(driver,url)=>driver.get(url),currentUrl:driver=>driver.getCurrentUrl(),beginStep:async()=>{},endStep:async()=>{},check:async()=>{},finish:async()=>{},close:async()=>{}}
  if(mode!=='1')throw new Error('Invalid managed native policy selection')
  if(!['http:','https:'].includes(target.protocol)||target.hostname!=='127.0.0.1'||!target.port||target.username||target.password||target.hash)
    throw new Error('Managed Selenium policy requires an explicitly selected IPv4 loopback origin')
  const ownedHttps=target.protocol==='https:'
  if((ownedHttps&&configuration.credentialProtected)||(!ownedHttps&&httpsRuntime))
    throw Error('Owned HTTPS relay credential or HTTP combination is not qualified')
  const tlsConfiguration=ownedHttps?ownedHttpsConfiguration(target):null
  if(process.env.APPRAISE_NATIVE_ALLOW_MUTATIONS==='true')
    throw new Error('Managed Selenium mutation permissions are not yet qualified')
  if(configuration.reviewedCustom)
    throw new Error('Managed Selenium policy does not admit unrestricted reviewed custom driver Actions')
  const origin=target.origin
  let credentialShield=false,credentialFillCount=0,credentialWasLoaded=false,credentialRequestId=null
  const credentialKinds=new Set(),credentialAuthHashes=new Set()
  const safeAuthHeaderNames=new Set(['host','connection','proxy-connection','content-type','content-length','accept','accept-encoding','accept-language','origin','referer','user-agent','priority','cache-control','pragma','dnt','sec-gpc','sec-ch-ua','sec-ch-ua-mobile','sec-ch-ua-platform','sec-fetch-site','sec-fetch-mode','sec-fetch-dest','sec-fetch-user'])
  const exactCredentialAuthUrl=url=>!!credentialAuthPath&&url.origin===origin&&url.pathname===credentialAuthPath&&!url.search&&!url.username&&!url.password&&!url.hash
  const exactCredentialFields=()=>credentialWasLoaded&&credentialFillCount===2&&credentialKinds.has('username')&&credentialKinds.has('password')&&credentialAuthHashes.size>0
  const shieldError='Credential-protected native network request blocked'
  const signal=configuration.signal
  let currentStep=null,grant=null,collector=null,permissionRequests=0,permissionApprovals=0,permissionConsumes=0,permissionViolations=0
  const permissionRequestIds=[],permissionConsumedIds=[]
  let topContext=null,activeNavigation=null,lastCompletedNavigation=null
  const revoke=()=>{if(grant){grant.resolve(false);grant=null}}
  const denyPermission=reason=>{
    permissionViolations++
    if(currentStep)currentStep.invalid=true
    revoke()
    violate(reason)
  }
  signal?.addEventListener('abort',()=>{if(currentStep)currentStep.invalid=true;revoke()},{once:true})
  const grantedWire=(request,url)=>{
    const values=request.rawHeaders.filter((_,i)=>i%2===0&&request.rawHeaders[i].toLowerCase()===GRANT_HEADER)
    const key=request.headers[GRANT_HEADER]
    if(!permission||!grant||typeof key!=='string'||values.length!==1||key!==grant.nonce||grant.step!==currentStep||grant.step.invalid||signal?.aborted||
       Date.now()>grant.expires||request.method!==grant.method||requestPath(url)!==grant.path||url.origin!==origin)return null
    const result=grant;grant=null
    return result
  }
  async function boundedBody(request){
    const declared=String(request.headers['content-length']??'0')
    if(!/^[0-9]{1,4}$/.test(declared)||Number(declared)>MAX_WRITE_BYTES||request.headers['transfer-encoding']||request.headers.expect)throw Error()
    const pieces=[];let bytes=0
    for await(const part of request){bytes+=part.length;if(bytes>MAX_WRITE_BYTES)throw Error();pieces.push(part)}
    if(bytes!==Number(declared))throw Error()
    return Buffer.concat(pieces)
  }
  const wireType=request=>String(request.headers['content-type']??'').split(';')[0].trim().toLowerCase()
  const acceptedTypes=new Set(['','application/json','text/plain','application/x-www-form-urlencoded'])
  const violations=[]
  const pending=new Set()
  const upstreams=new Set()
  const deniedSockets=new Set()
  let armed=false,nativeAllowed=0,proxiedAllowed=0,unscopedDenied=0,domain,browsingContext,subscription,intercept
  const violate=reason=>{if(armed&&violations.length<100)violations.push(reason)}
  // Every owned HTTP connection, or decrypted request in the explicitly owned
  // HTTPS relay, independently checks the actual wire method/body and grant.
  // No blind upstream HTTPS tunnel, external CONNECT, upgrade or user paths.
  let relay
  const handle=async(request,response,encrypted)=>{
    // Browser disconnects are ordinary transport events, not unhandled
    // worker exceptions. In particular the raw sockets handed to CONNECT /
    // upgrade no longer have the HTTP parser's error handler.
    request.on('error',()=>response.destroy())
    response.on('error',()=>request.destroy())
    const refuse=()=>{
      response.writeHead(403,{'Content-Type':'text/plain','Connection':'close'}).end('Managed native policy denied this request')
      request.resume()
    }
    if(ownedHttps!==encrypted){if(String(request.url??'').includes('127.0.0.1'))violate('Owned HTTPS relay denied a plaintext request');else unscopedDenied++;return refuse()}
    let url,wireGrant,body=Buffer.alloc(0)
    try{
      if(encrypted){
        if(request.headers.host!==target.host||typeof request.url!=='string'||!request.url.startsWith('/')||request.url.startsWith('//'))throw Error()
        url=new URL(request.url,origin)
        if(url.origin!==origin||url.hash||url.username||url.password)throw Error()
      }else url=new URL(request.url)
    }catch{if(encrypted)violate('Owned HTTPS relay denied invalid request target');return refuse()}
    const raw=encrypted?url.href:request.url
    if(credentialShield&&!(credentialAuthPath&&request.method==='POST'&&exactCredentialAuthUrl(url))){
      if(url.hostname==='127.0.0.1')violate(shieldError)
      else unscopedDenied++
      return refuse()
    }
    const read=!credentialShield&&allowedRequest(origin,request.method,raw)&&Number(request.headers['content-length']??0)===0&&!request.headers['transfer-encoding']
    if(read){
      if(Object.keys(request.headers).some(reserved)){denyPermission('Managed native policy denied a reserved permission header');return refuse()}
      if(armed)proxiedAllowed++
    }else{
      if(permission&&sameOrigin(origin,raw)&&request.method==='POST'&&(wireGrant=grantedWire(request,url))){
        try{
          body=await boundedBody(request)
          if(wireGrant.step.invalid||wireGrant.step!==currentStep||signal?.aborted||Date.now()>wireGrant.expires||
            !acceptedTypes.has(wireType(request))||wireType(request)!==wireGrant.contentType||digest(body)!==wireGrant.bodyHash)
            throw Error()
          if(wireGrant.credentialAuth&&(!credentialShield||!exactCredentialAuthUrl(url)||!exactCredentialFields()||
            wireType(request)!=='application/json'||!credentialAuthHashes.has(digest(body))||
            Object.keys(request.headers).some(name=>name!==GRANT_HEADER&&!safeAuthHeaderNames.has(name.toLowerCase()))))
            throw Error()
          permissionConsumes++
          wireGrant.step.consumed=true
          permissionConsumedIds.push(wireGrant.requestId)
          wireGrant.resolve(true)
        }catch{
          wireGrant.resolve(false);denyPermission('Managed native policy rejected a mismatched or expired permission wire request');return refuse()
        }
      }else{
        let loopback=false
        try{loopback=url.hostname==='127.0.0.1'}catch{}
        if(loopback){if(permission)denyPermission('Managed native policy denied a request without an exact one-use permission grant');else violate(explain(origin,request.method,raw))}
        else unscopedDenied++
        return refuse()
      }
    }
    const headers=wireGrant?.credentialAuth?
      {host:target.host,'content-type':'application/json','content-length':String(body.length),accept:'application/json',origin}:
      {...filteredHeaders(request.headers),host:target.host}
    let upstream
    const dispatch=encrypted?relay.request:http.request
    try{upstream=dispatch({hostname:'127.0.0.1',port:Number(target.port),method:request.method,path:url.pathname+url.search,headers,agent:false},remote=>{
      if(encrypted&&remote.statusCode>=300&&remote.statusCode<400){
        violate('Owned HTTPS relay refused an upstream redirect')
        remote.resume();response.writeHead(403,{'Content-Type':'text/plain','Connection':'close'}).end('Owned HTTPS redirect denied')
        return
      }
      response.writeHead(remote.statusCode,remote.statusMessage,filteredHeaders(remote.headers))
      remote.on('error',()=>response.destroy());remote.on('aborted',()=>response.destroy())
      remote.pipe(response)
    })}catch{if(encrypted&&!signal?.aborted)violate('Owned HTTPS relay upstream dispatch failed');if(wireGrant)denyPermission('Managed native approved wire dispatch failed');if(!response.headersSent)response.writeHead(502);response.end();return}
    upstreams.add(upstream)
    upstream.once('close',()=>upstreams.delete(upstream))
    upstream.on('error',()=>{if(encrypted&&!signal?.aborted)violate('Owned HTTPS relay upstream TLS or transport failed');if(!response.headersSent)response.writeHead(502);response.end()})
    request.on('aborted',()=>upstream.destroy())
    request.on('error',()=>upstream.destroy())
    response.on('error',()=>upstream.destroy())
    response.on('close',()=>{if(!response.writableFinished)upstream.destroy()})
    upstream.setTimeout(20000,()=>upstream.destroy())
    upstream.end(body)
  }
  const proxy=http.createServer((request,response)=>handle(request,response,false))
  const denySocket=(request,socket)=>{
    deniedSockets.add(socket)
    socket.once('close',()=>deniedSockets.delete(socket))
    socket.on('error',()=>socket.destroy())
    socket.setTimeout(2000,()=>socket.destroy())
    const loopback=(request.url??'').split(':')[0]==='127.0.0.1'||String(request.url??'').startsWith('http://127.0.0.1:')||String(request.url??'').startsWith('ws://127.0.0.1:')
    // Chrome may attempt browser-internal, non-loopback CONNECT telemetry
    // independently of the page. Always deny it on the wire. Attribute an
    // error to the case only when the page's native event or loopback target
    // identifies the attempt; do not invent a page action for background traffic.
    if(loopback)violate('Managed native policy denied a CONNECT or WebSocket upgrade')
    else unscopedDenied++
    socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n')
  }
  proxy.on('connection',socket=>socket.on('error',()=>socket.destroy()))
  if(ownedHttps)relay=await createOwnedHttpsRelay(target,tlsConfiguration,(request,response)=>handle(request,response,true),denySocket,violate)
  proxy.on('connect',(request,socket,head)=>ownedHttps?relay.connect(request,socket,head):denySocket(request,socket));proxy.on('upgrade',denySocket)
  proxy.on('clientError',(_error,socket)=>socket.destroy())
  try{await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve)})}catch(error){if(relay)await relay.close();throw error}
  const port=proxy.address().port
  options.enableBidi()
  options.addArguments('--proxy-server=http://127.0.0.1:'+port,'--proxy-bypass-list=<-loopback>',
    '--disable-background-networking','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1')
  const check=async()=>{
    const deadline=Date.now()+(permission?permission.waitMs+3500:2000)
    while(pending.size){
      const remaining=deadline-Date.now()
      if(remaining<=0)throw new Error('Managed native network decisions did not complete')
      let timer
      try{
        await Promise.race([Promise.allSettled([...pending]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Managed native network decisions did not complete')),remaining)})])
      }finally{clearTimeout(timer)}
    }
    if(violations.length)throw new Error(violations[0])
  }
  async function waitNativeNavigation(){
    if(!permission)return
    const deadline=Date.now()+15000
    while(activeNavigation){
      signal?.throwIfAborted()
      await check()
      if(Date.now()>=deadline)throw Error('Managed native navigation did not reach load')
      await sleep(25,undefined,{signal})
    }
    await check()
  }
  function withinActivation(step,timestamp,receivedWall,receivedMono){
    const activation=step?.activation
    if(!activation||!Number.isSafeInteger(timestamp)||timestamp<activation.startWall||timestamp>receivedWall||
      receivedMono<activation.startMono)return false
    if(activation.endWall!==undefined&&
      (timestamp>activation.endWall+ACTIVATION_TAIL_MS||receivedMono>activation.endMono+ACTIVATION_DELIVERY_DRAIN_MS))return false
    return true
  }
  async function decideMutation(event,request,receivedWall,receivedMono){
    const step=currentStep
    const refuse=async(reason)=>{
      denyPermission(reason)
      try{await domain.failRequest({request:request.request})}catch{}
    }
    if(!permission||!step||!step.eligible||step.invalid||step.claimed||event.context!==step.context||
      event.redirectCount!==0||event.navigation!==null||signal?.aborted||request.method!=='POST'||!sameOrigin(origin,request.url)||
      !Array.isArray(request.headers)||request.headers.some(header=>typeof header?.name!=='string'||reserved(header.name)))
      return refuse('Managed native policy denied an out-of-scope or duplicate mutation')
    if(!withinActivation(step,event.timestamp,receivedWall,receivedMono))
      return refuse('Managed native policy denied mutation outside trusted native activation timing')
    const url=new URL(request.url),exactPath=requestPath(url)
    const credentialAuth=credentialShield&&!!credentialAuthPath
    if(credentialShield&&(!credentialAuth||!exactCredentialAuthUrl(url)||!exactCredentialFields()||
      request.headers.some(header=>!safeAuthHeaderNames.has(header.name.toLowerCase()))))
      return refuse('Credential-protected native auth request outside reviewed path or header scope')
    if(exactPath===undefined||!Number.isSafeInteger(request.bodySize)||request.bodySize<0||request.bodySize>MAX_WRITE_BYTES)
      return refuse('Managed native policy denied an unsupported mutation URL or body size')
    step.claimed=true
    step.nativeRequestId=request.request
    let body=Buffer.alloc(0),contentType=''
    try{
      const headers=request.headers.filter(header=>header.name.toLowerCase()==='content-type')
      if(headers.length>1)throw Error()
      if(headers.length){if(headers[0].value?.type!=='string')throw Error();contentType=headers[0].value.value.split(';')[0].trim().toLowerCase()}
      if(!acceptedTypes.has(contentType)||(!contentType&&request.bodySize>0))throw Error()
      if(request.bodySize>0){
        if(!collector)throw Error()
        const data=await domain.getData({dataType:'request',collector,request:request.request,disown:true})
        if(data?.bytes?.type==='string')body=Buffer.from(data.bytes.value,'utf8')
        else if(data?.bytes?.type==='base64')body=Buffer.from(data.bytes.value,'base64')
        else throw Error()
        if(body.length!==request.bodySize||body.length>MAX_WRITE_BYTES)throw Error()
      }
    }catch{return refuse('Managed native policy could not verify exact native mutation bytes')}
    if(credentialAuth&&(contentType!=='application/json'||!credentialAuthHashes.has(digest(body))))
      return refuse('Credential-protected native auth body differed from exact approved credential form')
    if(step.invalid||signal?.aborted||currentStep!==step)return refuse('Managed native mutation permission expired before broker request')
    permissionRequests++
    const requestId=randomUUID()
    permissionRequestIds.push(requestId)
    const approved=await askPermission(permission,{requestId,caseId:configuration.caseId,stepId:step.id,origin,method:request.method,path:exactPath},signal)
    if(!approved||step.invalid||signal?.aborted||currentStep!==step)return refuse('Managed native mutation permission refused, cancelled or expired')
    permissionApprovals++
    const nonce=randomUUID()
    let resolve
    const consumed=new Promise(r=>{resolve=r})
    const item={nonce,requestId,step,credentialAuth,method:request.method,path:exactPath,bodyHash:digest(body),contentType,expires:Date.now()+1500,resolve}
    grant=item
    try{
      await domain.continueRequest({request:request.request,headers:[...request.headers,{name:GRANT_HEADER,value:{type:'string',value:nonce}}]})
      let timer
      try{
        if(!await Promise.race([consumed,new Promise(r=>{timer=setTimeout(()=>r(false),1500)})]))
          return refuse('Managed native approval was not consumed by an exact wire request')
      }finally{clearTimeout(timer)}
    }catch{return refuse('Managed native request continuation failed')}
  }
  return {
    async startCredentialShield(){
      if(!credentialMode)throw Error('Credential shield unavailable')
      if(credentialShield){await check();return}
      const deadline=Date.now()+3000
      while(true){
        signal?.throwIfAborted()
        await check()
        if(!pending.size&&!upstreams.size)break
        if(Date.now()>=deadline)throw Error('Native credential pre-fill requests did not drain')
        await sleep(25,undefined,{signal})
      }
      if(!nativeAllowed||!proxiedAllowed)throw Error('Native credential selected deployment was not observed')
      credentialShield=true
    },
    credentialLoaded(id,authHashes){
      if(!credentialShield||credentialWasLoaded||
        (credentialMode==='brokered-http-loopback-v1'?!/^[a-f0-9-]{36}$/.test(id??''):id!==null))
        throw Error('Native credential load identity invalid')
      if(credentialAuthPath){
        if(!Array.isArray(authHashes)||authHashes.length!==2||authHashes.some(value=>typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)))
          throw Error('Native credential auth body binding unavailable')
        for(const hash of authHashes)credentialAuthHashes.add(hash)
      }else if(authHashes!==undefined)throw Error('Unexpected native credential auth form binding')
      credentialWasLoaded=true;credentialRequestId=id
    },
    credentialFilled(kind){
      if(!credentialShield||!credentialWasLoaded||credentialFillCount>=128)throw Error('Native credential fill evidence invalid')
      if(credentialAuthPath&&(!['username','password'].includes(kind)||credentialKinds.has(kind)))throw Error('Native auth requires exactly one fill per credential field kind')
      credentialKinds.add(kind)
      credentialFillCount++
    },
    permissionMode:permission?'per-request-v1':null,
    credentialAuthSubmission:!!credentialAuthPath,
    async beginStep(identity,eligible,driver){
      if(!permission)return
      if(currentStep||identity.caseId!==configuration.caseId||typeof identity.stepId!=='string')throw Error('Managed native Action permission overlap or identity mismatch')
      await waitNativeNavigation()
      // Read-only successor Actions must not issue a classic script command
      // merely to open the permission scope. ChromeDriver can serialize that
      // command behind a navigation whose BiDi request is still intercepted.
      if(!eligible){currentStep={id:identity.stepId,eligible:false,context:null,claimed:false,invalid:false};return}
      const topLevel=await driver.executeScript(()=>window===window.top)
      const handle=await driver.getWindowHandle()
      currentStep={id:identity.stepId,eligible:topLevel&&handle===topContext,context:handle,claimed:false,invalid:false}
    },
    beginActivation(context){
      const step=currentStep
      if(!permission||!step?.eligible||step.invalid||step.activation||context!==step.context||
        context!==topContext||signal?.aborted)throw Error('Managed native pointer activation unavailable')
      step.activation={startWall:Date.now(),startMono:performance.now()}
    },
    endActivation(context,completed){
      const step=currentStep,activation=step?.activation
      if(!activation||activation.endWall!==undefined||context!==step.context)throw Error('Managed native pointer activation mismatch')
      activation.endWall=Date.now()
      activation.endMono=performance.now()
      if(!completed||activation.endWall<activation.startWall||activation.endMono<activation.startMono){
        step.invalid=true;revoke()
      }
    },
    async endStep(){
      if(!permission)return
      try{
        // A request already initiated by native pointer dispatch can be
        // delivered to Node after the 50ms initiation tail. Keep the exact
        // Action receptive for a bounded extra delivery drain only; the
        // independent native event timestamp decides when it was initiated.
        if(currentStep?.eligible&&currentStep.activation?.endMono!==undefined){
          const deliveryDeadline=currentStep.activation.endMono+ACTIVATION_DELIVERY_DRAIN_MS
          while(!currentStep.claimed&&!currentStep.invalid&&!violations.length&&performance.now()<deliveryDeadline){
            signal?.throwIfAborted()
            await sleep(Math.min(10,Math.max(1,deliveryDeadline-performance.now())),undefined,{signal})
          }
        }
        await check()
        if(currentStep?.consumed){
          // Wire consumption proves dispatch, not response observation. A
          // fetch callback may navigate on response headers and discard its
          // body, so require native response observation and navigation
          // before issuing the next classic WebDriver assertion.
          const deadline=Date.now()+15000
          while(!currentStep.responseObserved){
            signal?.throwIfAborted()
            if(currentStep.responseFailed||Date.now()>=deadline)throw Error('Managed native approved mutation response was not observed')
            await check();await sleep(25,undefined,{signal})
          }
          await sleep(100,undefined,{signal})
          await waitNativeNavigation()
        }
      }finally{if(currentStep)currentStep.invalid=true;currentStep=null;revoke()}
    },
    async attach(driver){
      const {Network}=require('selenium-webdriver/bidi/generated/network')
      const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
      domain=await Network.create(driver)
      browsingContext=await BrowsingContext.create(driver)
      if(permission){
        topContext=await driver.getWindowHandle()
        await browsingContext.addCallback({method:'browsingContext.navigationStarted'},event=>{
          if(event?.context===topContext&&typeof event.navigation==='string')activeNavigation=event.navigation
        })
        await browsingContext.addCallback({method:'browsingContext.load'},event=>{
          if(event?.context===topContext&&typeof event.navigation==='string'){lastCompletedNavigation=event.navigation;if(event.navigation===activeNavigation)activeNavigation=null}
        })
        const navigationFailed=event=>{
          if(event?.context===topContext&&event.navigation===activeNavigation){activeNavigation=null;violate('Managed native browser navigation failed')}
        }
        await browsingContext.addCallback({method:'browsingContext.navigationAborted'},navigationFailed)
        await browsingContext.addCallback({method:'browsingContext.navigationFailed'},navigationFailed)
        const responseObserved=event=>{
          if(currentStep?.nativeRequestId&&event?.request?.request===currentStep.nativeRequestId)currentStep.responseObserved=true
        }
        await domain.addCallback({method:'network.responseStarted'},responseObserved)
        await domain.addCallback({method:'network.responseCompleted'},responseObserved)
        await domain.addCallback({method:'network.fetchError'},event=>{
          if(currentStep?.nativeRequestId&&event?.request?.request===currentStep.nativeRequestId)currentStep.responseFailed=true
        })
        try{const result=await domain.addDataCollector({dataTypes:['request'],maxEncodedDataSize:MAX_WRITE_BYTES,collectorType:'blob'});collector=result?.collector}catch{}
      }
      // Native protocol revisions may add optional metadata. Validate only the
      // actual guard-critical wire fields rather than trusting a broader generated record.
      subscription=await domain.addCallback({method:'network.beforeRequestSent'},event=>{
        const receivedWall=Date.now(),receivedMono=performance.now()
        const request=event?.request
        if(!request||typeof request.request!=='string'||typeof request.url!=='string'||typeof request.method!=='string'||typeof event.isBlocked!=='boolean'){
          violate('Managed native browser emitted an invalid request decision event')
          if(event?.isBlocked===true&&typeof request?.request==='string')void domain.failRequest({request:request.request}).catch(()=>undefined)
          return
        }
        if(permission&&event.context===topContext&&typeof event.navigation==='string'&&event.navigation!==lastCompletedNavigation)activeNavigation=event.navigation
        const allowed=!credentialShield&&allowedRequest(origin,request.method,request.url)
        if(!event.isBlocked){
          if(!allowed)violate(credentialShield?shieldError:explain(origin,request.method,request.url))
          return
        }
        const work=Promise.resolve().then(async()=>{
          if(!intercept||!Array.isArray(event.intercepts)||!event.intercepts.includes(intercept)){
            violate('Managed native browser request had no matching interception decision')
            await domain.failRequest({request:request.request});return
          }
          if(!allowed||credentialShield){
            if(permission&&(!credentialShield||credentialAuthPath))return decideMutation(event,request,receivedWall,receivedMono)
            violate(credentialShield?shieldError:explain(origin,request.method,request.url))
            await domain.failRequest({request:request.request});return
          }
          nativeAllowed++
          await domain.continueRequest({request:request.request})
        }).catch(async()=>{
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
    async currentUrl(driver){
      if(!permission)return driver.getCurrentUrl()
      await waitNativeNavigation()
      const tree=await browsingContext.getTree({root:topContext,maxDepth:0})
      const current=tree?.contexts?.find(item=>item.context===topContext)
      if(!current||typeof current.url!=='string')throw Error('Managed native URL context unavailable')
      return current.url
    },
    check,
    async finish(){
      // Delay only the managed policy's terminal check so immediate asynchronous
      // requests caused by the last action have a decision before test success.
      await sleep(300)
      await check()
      if(credentialMode&&(!credentialShield||!credentialWasLoaded||credentialFillCount<1))throw Error('Native credential DOM fill evidence unavailable')
      if(credentialAuthPath&&(!exactCredentialFields()||permissionRequests!==1||permissionApprovals!==1||permissionConsumes!==1||permissionViolations!==0))
        throw Error('Native credential auth submission evidence incomplete')
      return {scope:ownedHttps?(permission?'https-loopback-per-request-v1':'https-loopback-get-head-v1'):credentialAuthPath?'http-loopback-credential-auth-v1':credentialMode?'http-loopback-credential-dom-v1':permission?'http-loopback-per-request-v1':'http-loopback-get-head-v1',continuedReadRequests:nativeAllowed,proxiedReadAttempts:proxiedAllowed,unscopedWireDenials:unscopedDenied,...(ownedHttps?{tlsTrustHash:tlsConfiguration.trustHash}:{}),...(permission?{permissionMode:'per-request-v1',permissionRequests,permissionApprovals,permissionConsumes,permissionViolations,permissionRequestIds,permissionConsumedIds}:{}),...(credentialMode?{credentialMode,credentialFillCount,...(credentialRequestId?{credentialRequestId}:{})}:{})}
    },
    async close(){
      // The native driver is already being quit or failed to start. Destroy only
      // this case's owned forwarding sockets; never touch another process.
      revoke()
      credentialAuthHashes.clear()
      for(const request of upstreams)request.destroy()
      for(const socket of deniedSockets)socket.destroy()
      if(relay)await relay.close()
      proxy.closeAllConnections()
      await new Promise(resolve=>proxy.close(()=>resolve()))
    },
  }
}
module.exports={createManagedPolicy}
`
