import { createHash, X509Certificate } from 'node:crypto'

export const playwrightDirectHttpsMarker = '// appraise-native-managed-direct-https: authorized-request-v1'
export const directHttpsTrustDomain = 'appraise-native-direct-https-ca-v1\n'
/** SHA256(domain UTF8 || ordered raw32 SHA256(CA DER)), no target private key. */
export function playwrightDirectHttpsTrustHash(authorities: readonly (string | Buffer)[]) {
  const hash = createHash('sha256').update(directHttpsTrustDomain)
  for (const ca of authorities) hash.update(createHash('sha256').update(new X509Certificate(ca).raw).digest())
  return 'sha256:' + hash.digest('hex')
}

/** The browser never makes the upstream TLS connection in this mode. Each
 * intercepted request has an independently validated, bounded HTTPS response,
 * fulfilled through Playwright; the deny-all browser proxy never forwards. */
export const playwrightDirectHttpsSource = `
const DIRECT_REQUESTS=128,DIRECT_CONCURRENCY=8,DIRECT_RESOURCE_BYTES=4*1024*1024,DIRECT_CASE_BYTES=16*1024*1024
const DIRECT_REQUEST_TIMEOUT=8000
function directTrust(){
  const fs=require('node:fs'),path=require('node:path'),tls=require('node:tls'),{createHash,X509Certificate}=require('node:crypto')
  try{
    const file=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE
    let authorities,trustMode
    if(file){
      if(!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error('CA file identity')
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
      let bytes
      try{
        const stat=fs.fstatSync(fd)
        if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.size<1||stat.size>65536)
          throw Error('Public CA file scope')
        bytes=fs.readFileSync(fd)
      }finally{fs.closeSync(fd)}
      if(!/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\\s]+-----END CERTIFICATE-----$/.test(bytes.toString().trim()))throw Error('Public CA certificate')
      const ca=new X509Certificate(bytes),now=Date.now()
      if(!ca.ca||!ca.verify(ca.publicKey)||now<Date.parse(ca.validFrom)||now>Date.parse(ca.validTo))throw Error('Public root CA invalid')
      authorities=[bytes];trustMode='custom-public-ca'
    }else{
      // Explicit original Node bundle: no ambient NODE_EXTRA_CA_CERTS/SSL_CERT_FILE.
      authorities=[...tls.rootCertificates];trustMode='node-builtin-ca'
    }
    const hash=createHash('sha256').update('appraise-native-direct-https-ca-v1\\n')
    for(const ca of authorities)hash.update(createHash('sha256').update(new X509Certificate(ca).raw).digest())
    const trustHash='sha256:'+hash.digest('hex')
    if(!/^sha256:[a-f0-9]{64}$/.test(process.env.APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH||'')||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH!==trustHash)
      throw Error('Approved public CA identity changed.')
    return {authorities,trustMode,trustHash}
  }catch{throw Error('Managed direct HTTPS requires its exact approved public CA trust identity.')}
}
// Use a single resolver snapshot before browser launch. Every later socket
// uses only the selected address; TLS still validates the original URL host.
function directPublicIPv4(address){
  if(!require('node:net').isIPv4(address))return false
  const [a,b,c]=address.split('.').map(Number)
  return a>0&&a<224&&a!==10&&a!==127&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&
    !(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===2||b===88&&c===99))&&
    !(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113)
}
async function directPinnedTarget(target,trustMode){
  const net=require('node:net'),dns=require('node:dns/promises')
  const host=target.hostname,port=Number(target.port||443)
  const failure=()=>Error('Managed direct HTTPS requires an approved public IPv4 target or explicit owned loopback qualification.')
  const own=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK
  if(own&&own!=='1')throw failure()
  const isOwned=own==='1'
  if(isOwned&&(trustMode!=='custom-public-ca'||!target.port||!['127.0.0.1','localhost'].includes(host)))throw failure()
  if(net.isIP(host)){
    if(isOwned?host!=='127.0.0.1':!directPublicIPv4(host))throw failure()
    return {host,port,address:host}
  }
  if(!isOwned&&(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal')))throw failure()
  let results,timer
  try{
    results=await Promise.race([dns.lookup(host,{all:true,verbatim:true}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(failure()),5000)})])
  }catch{throw failure()}finally{clearTimeout(timer)}
  if(!Array.isArray(results)||!results.length||results.length>32)throw failure()
  if(isOwned){
    if(host!=='localhost'||!results.some(item=>item.address==='127.0.0.1'&&item.family===4)||
      results.some(item=>!((item.address==='127.0.0.1'&&item.family===4)||(item.address==='::1'&&item.family===6))))throw failure()
    return {host,port,address:'127.0.0.1'}
  }
  // IPv4-only admission: reject mixed or special answers rather than selecting
  // a convenient public result from a potentially private/rebinding response.
  if(results.some(item=>item.family!==4||!directPublicIPv4(item.address)))throw failure()
  return {host,port,address:results[0].address}
}
function directPinnedLookup(deployment){
  return (hostname,options,callback)=>{
    if(hostname!==deployment.host)return callback(Error('Managed direct HTTPS pinned host changed.'))
    if(options?.all)return callback(null,[{address:deployment.address,family:4}])
    callback(null,deployment.address,4)
  }
}
async function startDirectHttpsTransport(baseUrl,allowChanges){
  if(process.env.APPRAISE_NATIVE_POLICY!=='1'||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY!=='authorized-request-v1'||process.platform==='win32'||
     process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH||
     process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_USERNAME)
    throw Error('Managed direct HTTPS requires its distinct anonymous authorized-request scope.')
  const sessionMode=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY
  if(sessionMode&&sessionMode!=='ephemeral-exact-origin-cookie-v1')throw Error('Managed direct HTTPS session scope invalid.')
  const target=new URL(baseUrl)
  if(target.protocol!=='https:'||target.username||target.password||target.search||target.hash||
     !/^[a-z0-9.-]{1,253}$/.test(target.hostname)||target.hostname.startsWith('.')||target.hostname.endsWith('.')||target.hostname.includes('..'))
    throw Error('Managed direct HTTPS requires an exact approved HTTPS origin.')
  const trust=directTrust(),deployment=await directPinnedTarget(target,trust.trustMode)
  const permission=createPermissionGate(target.origin,allowChanges)
  if(allowChanges&&!permission)throw Error('Managed direct HTTPS writes require one explicit reviewed permission.')
  const http=require('node:http')
  let egressDenials=0
  const sockets=new Set()
  const track=socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>socket.destroy())}
  // Browser network requests outside native interception are never forwarded.
  const server=http.createServer((_request,response)=>{egressDenials++;response.writeHead(403,{'Connection':'close'}).end()})
  server.on('connection',track)
  server.on('connect',(_request,socket)=>{egressDenials++;socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n')})
  server.on('upgrade',(_request,socket)=>{egressDenials++;socket.destroy()})
  server.on('clientError',(_error,socket)=>{egressDenials++;socket.destroy()})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  return {directMode:true,sessionMode,target,trust,deployment,permission,mutationAllowed:allowChanges,egressDenials:()=>egressDenials,
    args:['--proxy-server=http://127.0.0.1:'+server.address().port,'--proxy-bypass-list=<-loopback>','--disable-quic','--disable-http2','--disable-background-networking','--dns-prefetch-disable','--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1','--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    close:async()=>{permission?.close();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve))}
  }
}
function directRequestHeaders(request,headers,body,target){
  // No ambient identity, arbitrary credentials, method overrides, internal grants
  // or browser-specific authorization/data-bearing metadata reach upstream.
  const forbidden=['cookie','authorization','proxy-authorization','x-http-method-override','x-method-override','x-http-method','x-original-url','x-rewrite-url',GRANT_HEADER]
  if(forbidden.some(key=>Object.hasOwn(headers,key)))throw Error('Unreviewed identity or override')
  if(headers.origin&&headers.origin!==target.origin)throw Error('Unreviewed source origin')
  if(headers['content-encoding']&&headers['content-encoding']!=='identity')throw Error('Encoded request body')
  const outgoing={'accept':request.resourceType()==='document'?'text/html,application/xhtml+xml,text/plain,application/json':'*/*',
    'accept-encoding':'identity','user-agent':'Appraise-Managed-Direct/1','cache-control':'no-store'}
  if(request.method()==='POST'){
    const mime=(headers['content-type']||'').trim().toLowerCase()
    if(!/^(application\\/(?:json|x-www-form-urlencoded)|text\\/plain)(?:;\\s*charset=utf-8)?$/.test(mime)||body.length>MAX_PERMISSION_BODY)
      throw Error('Unreviewed body format')
    // First anonymous scope is not a credential submission mechanism.
    const text=body.toString('utf8')
    let decoded=text
    try{decoded=decodeURIComponent(text.replace(/\\+/g,' '))}catch{throw Error('Invalid encoded body')}
    if(/pass(?:word|code|phrase)|secret|token|credential|authorization|api[-_ ]?key|session[-_ ]?id|otp/i.test(decoded))
      throw Error('Protected body not admitted')
    outgoing['content-type']=mime;outgoing['content-length']=String(body.length);outgoing['origin']=target.origin
  }
  return outgoing
}
function directRequestScope(request,target,mutationAllowed){
  const url=new URL(request.url()),method=request.method()
  if(url.protocol!=='https:'||url.origin!==target.origin||url.username||url.password||url.hash||url.href.length>4096||
     request.redirectedFrom()||!['GET','HEAD',...(mutationAllowed?['POST']:[])].includes(method))
    throw Error('Unreviewed browser request')
  if(url.search.length>1024||[...url.searchParams].some(([name,value])=>
      /^(?:action|cmd|command|method|operation|intent|redirect|returnTo|callback|url|code|signature|sig)$/i.test(name)||
      /pass(?:word|code|phrase)|secret|token|credential|authorization|api[-_ ]?key|session[-_ ]?id|otp/i.test(name+'='+value)))
    throw Error('Unreviewed or protected query')
  return url
}
async function guardDirectHttpsContext(context,policy,use,testInfo){
  const ids=testInfo.annotations.filter(a=>a.type==='appraise.caseId')
  if(ids.length!==1||typeof ids[0].description!=='string'||!ids[0].description)throw Error('Direct HTTPS case identity missing.')
  const caseId=ids[0].description,beforeWire=policy.egressDenials(),permissionBefore=policy.permission?.snapshot()
  const session=policy.sessionMode?require('./direct-session.cjs').createDirectSession({origin:policy.target.origin}):null
  let serial=Promise.resolve()
  const active=new Set(),work=new Set(),observed=new Set(),routed=new WeakSet()
  let closing=false,anonymousViolation=false,totalRequests=0,bytes=0,denied=0,tlsVerified=0,tlsRejected=0,authorizedReads=0,authorizedWrites=0,upstreamReads=0,upstreamWrites=0,fulfilled=0,droppedCookies=0
  const deny=()=>{denied++;policy.permission?.deny()}
  const rejectRoute=async route=>{deny();await route.abort('blockedbyclient').catch(()=>{})}
  const cancelled=()=>closing||anonymousViolation||cancelledPermissionRun()
  context.on('request',request=>{
    if(/^https?:/i.test(request.url())){
      if(observed.size>DIRECT_REQUESTS)deny();else observed.add(request)
    }
  })
  function forward(url,method,headers,body,controller){
    const https=require('node:https'),tls=require('node:tls')
    return new Promise((resolve,reject)=>{
      let settled=false,verified=false,timer
      const finish=(error,result)=>{
        if(settled)return
        settled=true;clearTimeout(timer)
        if(error){if(!verified)tlsRejected++;reject(Error('Managed direct HTTPS upstream unavailable.'))}else resolve(result)
      }
      let req
      try{
        req=https.request(url,{method,headers,ca:policy.trust.authorities,rejectUnauthorized:true,
          checkServerIdentity:tls.checkServerIdentity,minVersion:'TLSv1.2',family:4,autoSelectFamily:false,lookup:directPinnedLookup(policy.deployment),agent:false,signal:controller.signal},response=>{
          if(!response.socket?.encrypted||response.socket.authorized!==true||response.socket.remoteAddress!==policy.deployment.address||response.socket.remotePort!==policy.deployment.port){response.destroy();finish(true);return}
          verified=true;tlsVerified++
          const status=response.statusCode||0,h=response.headers
          const declared=h['content-length']
          if(status<200||status>=600||(status>=300&&status<400)||h.refresh||h['content-disposition']||
            (h['content-encoding']&&h['content-encoding']!=='identity')||
            (declared!==undefined&&(!/^\\d+$/.test(declared)||Number(declared)>DIRECT_RESOURCE_BYTES))){
            response.destroy();finish(true);return
          }
          if(!session&&(Object.hasOwn(h,'set-cookie')||Object.hasOwn(h,'set-cookie2'))){
            // Anonymous scope cannot silently turn a session-bearing response
            // into a different page. Stop immediately; never fulfill its body.
            droppedCookies++;anonymousViolation=true
            for(const other of active)if(other!==controller)other.abort()
            response.destroy();finish(true);return
          }
          const chunks=[];let size=0
          response.on('data',chunk=>{
            const nextSize=size+chunk.length,nextBytes=bytes+chunk.length
            if(nextSize>DIRECT_RESOURCE_BYTES||nextBytes>DIRECT_CASE_BYTES){response.destroy();finish(true);return}
            size=nextSize;bytes=nextBytes;chunks.push(chunk)
          })
          response.on('error',()=>finish(true))
          response.on('aborted',()=>finish(true))
          response.on('end',()=>{
            try{
              if(!response.complete||cancelled())throw Error('Managed direct HTTPS response incomplete.')
              const body=method==='HEAD'?Buffer.alloc(0):Buffer.concat(chunks)
              const sessionResponse=session?.prepareResponse({url:url.href,statusCode:status,rawHeaders:response.rawHeaders,body})
              // Use the helper's sanitized metadata before reapplying this
              // engine's narrow response-header allowlist.
              const safeRaw=sessionResponse?.rawHeaders||response.rawHeaders
              const available=new Set()
              for(let i=0;i<safeRaw.length;i+=2)available.add(safeRaw[i].toLowerCase())
              const headers={'content-type':available.has('content-type')&&typeof h['content-type']==='string'&&h['content-type'].length<=240?h['content-type']:'application/octet-stream',
                'cache-control':'no-store','x-content-type-options':'nosniff'}
              for(const name of ['content-security-policy','content-language','x-frame-options','referrer-policy'])
                if(available.has(name)&&typeof h[name]==='string'&&h[name].length<=4096)headers[name]=h[name]
              finish(false,{response:{status,headers,body},commitSession:()=>sessionResponse?.commit()})
            }catch{if(session)anonymousViolation=true;finish(true)}
          })
        })
        req.on('error',()=>finish(true))
        req.on('upgrade',(_response,socket)=>{socket.destroy();finish(true)})
        timer=setTimeout(()=>{controller.abort();finish(true)},DIRECT_REQUEST_TIMEOUT)
        req.end(method==='POST'?body:undefined)
      }catch{req?.destroy();finish(true)}
    })
  }
  async function handle(route){
    const request=route.request()
    routed.add(request)
    const controller=new AbortController()
    if(cancelled()||++totalRequests>DIRECT_REQUESTS||active.size>=DIRECT_CONCURRENCY){await rejectRoute(route);return}
    active.add(controller)
    try{
      const url=directRequestScope(request,policy.target,policy.mutationAllowed)
      const originalHeaders=await request.allHeaders(),body=request.postDataBuffer()||Buffer.alloc(0),method=request.method()
      if(cancelled()||(method!=='POST'&&body.length))throw Error('Unreviewed body')
      const headers=directRequestHeaders(request,originalHeaders,body,policy.target)
      // Never let a session value appear in an external permission request path.
      session?.assertNoExposedCookie(url.href)
      let grant
      if(method==='POST'){
        grant=policy.permission&&await policy.permission.authorize(request,originalHeaders)
        if(!grant||cancelled())throw Error('Reviewed permission unavailable')
        authorizedWrites++
      }else authorizedReads++
      // The grant and cookie exist only in this worker. No browser-originated
      // cookie, token, or identity can be used as session authority.
      const cookie=session?.prepareRequest(url.href,{headers:originalHeaders,body})
      if(cookie)headers.cookie=cookie
      if(method==='POST'){
        if(!policy.permission.consumeDirect(grant,url,method,body))throw Error('Reviewed permission not consumed')
        upstreamWrites++
      }else upstreamReads++
      const result=await forward(url,method,headers,body,controller)
      if(cancelled())throw Error('Managed direct HTTPS cancelled.')
      await route.fulfill(result.response)
      result.commitSession?.()
      fulfilled++
    }catch{if(session)anonymousViolation=true;await rejectRoute(route)}
    finally{active.delete(controller)}
  }
  await context.route('**/*',route=>{
    let job
    if(session){
      if(work.size>=DIRECT_CONCURRENCY){anonymousViolation=true;job=rejectRoute(route)}
      else {job=serial.then(()=>handle(route));serial=job.catch(()=>{})}
    }else job=handle(route)
    work.add(job);void job.finally(()=>work.delete(job)).catch(()=>{})
    return job
  })
  await context.routeWebSocket('**/*',async socket=>{
    deny();await socket.close({code:1008,reason:'Managed direct HTTPS network policy'})
  })
  const poll=setInterval(()=>{if(cancelledPermissionRun())for(const controller of active)controller.abort()},50)
  let closeFailure
  try{await use(context)}
  finally{
    closing=true;clearInterval(poll)
    if(active.size)policy.permission?.deny()
    for(const controller of active)controller.abort()
    await Promise.allSettled([...work])
    try{await context.close()}catch(error){closeFailure=error}
    for(const request of observed)if(!routed.has(request))deny()
    const after=policy.permission?.snapshot()
    const permissionReceipt=permissionBefore&&after?{
      permissionMode:'per-request-v1',permissionRequests:after.requests-permissionBefore.requests,
      permissionApprovals:after.approvals-permissionBefore.approvals,permissionConsumes:after.consumes-permissionBefore.consumes,
      permissionViolations:after.violations-permissionBefore.violations,
      permissionRequestIds:after.requestIds.slice(permissionBefore.requestIds.length),
      permissionConsumedIds:after.consumedIds.slice(permissionBefore.consumedIds.length)
    }:undefined
    if(permissionReceipt)denied+=permissionReceipt.permissionViolations
    const sessionReceipt=session?.receipt()
    session?.close()
    if(!tlsVerified||fulfilled!==tlsVerified||tlsVerified!==upstreamReads+upstreamWrites||tlsRejected||closeFailure||
       (sessionReceipt&&(sessionReceipt.directSessionAcceptedCookies!==1||sessionReceipt.directSessionStrippedCookieResponses!==1||!sessionReceipt.directSessionCookieRequests||sessionReceipt.directSessionRejectedCookies)))denied++
    testInfo.annotations.push({type:'appraise.policyReceipt',description:JSON.stringify({
      version:'1',scope:sessionReceipt?(permissionReceipt?'https-direct-session-authorized-per-request-v1':'https-direct-session-authorized-read-v1'):(permissionReceipt?'https-direct-authorized-per-request-v1':'https-direct-authorized-read-v1'),caseId,mutationAllowed:policy.mutationAllowed,
      continuedReadRequests:0,continuedMutationRequests:0,proxiedReadAttempts:0,proxiedMutationAttempts:0,
      deniedRequests:denied,unscopedWireDenials:policy.egressDenials()-beforeWire,
      directTrustHash:policy.trust.trustHash,directTrustMode:policy.trust.trustMode,
      directAuthorizedReadRequests:authorizedReads,directAuthorizedMutationRequests:authorizedWrites,
      directUpstreamReadAttempts:upstreamReads,directUpstreamMutationAttempts:upstreamWrites,
      directFulfilledResponses:fulfilled,directResponseBytes:bytes,directDroppedCookieResponses:droppedCookies,
      tlsVerifiedRequests:tlsVerified,tlsRejectedRequests:tlsRejected,...permissionReceipt,...sessionReceipt
    })})
    if(denied){
      testInfo.annotations.push({type:'appraise.policyDenied',description:'managed-origin-method'})
      throw Error('Managed direct HTTPS request or transport evidence denied.')
    }
  }
}
`
