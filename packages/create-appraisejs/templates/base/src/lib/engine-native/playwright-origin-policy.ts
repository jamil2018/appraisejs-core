import { playwrightDirectHttpsMarker, playwrightDirectHttpsSource } from './playwright-direct-https'
import { playwrightPermissionSource } from './playwright-per-request-permission'
import { playwrightHttpsPolicyMarker, playwrightHttpsTransportSource } from './playwright-https-transport'
import { nativeCredentialLoginMarker } from './credential-login-scope'
import { chromiumOriginGuard } from '@/lib/native-compiler/chromium-origin-guard'

/** Reuse the existing owner-scoped Chromium forward proxy, but restrict the
 * first managed native policy to literal HTTP loopback. Every HTTP hop is
 * inspected, including redirects that Playwright's route handler may miss.
 * No CONNECT tunnel, websocket upgrade, arbitrary origin or unchecked write.
 */
function replaceOnce(source: string, from: string, to: string) {
  if (source.split(from).length !== 2) throw Error('Origin proxy contract changed; requalify the native policy.')
  return source.replace(from, () => to)
}
const proxySource = [
  [
    'async function startOriginProxy(baseUrl) {',
    'async function startOriginProxy(baseUrl, allowChanges) {\n  const timeoutMs = 15000',
  ],
  ["  const net = require('node:net')\n", ''],
  [
    '  const target = new URL(baseUrl)',
    `  const target = new URL(baseUrl)
  if(!['http:','https:'].includes(target.protocol) || target.hostname!=='127.0.0.1' || !target.port || target.username || target.password || target.search || target.hash)
    throw Error('Managed native origin policy requires an explicit owned loopback environment.')
  const httpsMode=target.protocol==='https:'
  if(!httpsMode&&(process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH))
    throw Error('Managed HTTPS scope does not match the reviewed origin.')
  const https=httpsMode?require('node:https'):undefined
  const tlsMaterial=httpsMode?readOwnedHttpsMaterial(target):undefined
  let blocked=0, proxiedReadAttempts=0, proxiedMutationAttempts=0, credentialViolations=0
  let scopedWireDenials=0,tlsVerifiedRequests=0,tlsRejectedRequests=0
  const denyScoped=()=>{scopedWireDenials++;permission?.deny();recordDenial()}
  const rejectTls=()=>{tlsRejectedRequests++;denyScoped()}
  let protectedCredential
  function protectCredentials(values) {
    if(!permission||protectedCredential||typeof values.password!=='string')throw Error('Managed credential transport scope is unavailable.')
    const raw=[values.password,values.username,values.username?values.username+':'+values.password:undefined].filter(Boolean)
    protectedCredential=new Set(raw.flatMap(value=>[value,encodeURIComponent(value),new URLSearchParams({v:value}).toString().slice(2),Buffer.from(value).toString('base64'),Buffer.from(value).toString('base64url')]))
  }
  function containsCredential(value) {
    if(!protectedCredential)return false
    const text=String(value)
    let decoded=text
    try{decoded=decodeURIComponent(text)}catch{}
    return [...protectedCredential].some(secret=>text.includes(secret)||decoded.includes(secret))
  }
  function credentialHeadersAllowed(headers) {
    return !protectedCredential||!Object.entries(headers).some(([name,value])=>name!==GRANT_HEADER&&containsCredential(value))
  }
  function clearCredentialMaterial(){protectedCredential=undefined}
  const recordDenial=()=>{blocked++}
  const permission=createPermissionGate(target.origin,allowChanges)
  if(httpsMode&&allowChanges&&!permission)throw Error('Managed HTTPS mutations require explicit per-request permission.')
  const allowedMethods=new Set(allowChanges?(httpsMode?['GET','HEAD','POST']:['GET','HEAD','POST','PUT','PATCH','DELETE']):['GET','HEAD'])
  function permits(raw,method,hasBody=false) {
    try { const url=new URL(raw); return url.protocol===target.protocol && url.origin===target.origin && !url.username && !url.password && !containsCredential(url.href) && allowedMethods.has(method) && (!['GET','HEAD'].includes(method)||!hasBody) }
    catch { return false }
  }`,
  ],
  [
    '  const server = http.createServer((request, response) => {',
    '  async function forward(request,response,secure=false) {',
  ],
  [
    '    try { destination = new URL(request.url) } catch { response.writeHead(400).end(); return }',
    `    try {
      if(httpsMode){
        if(!secure){recordDenial();response.writeHead(403).end();return}
        if(typeof request.url!=='string'||!request.url.startsWith('/')||request.url.startsWith('//')||request.headers.host!==target.host){
          denyScoped();response.writeHead(403).end();return
        }
        destination=new URL(request.url,target.origin)
      }else destination=new URL(request.url)
    } catch { if(secure)denyScoped();else recordDenial();response.writeHead(400).end();return }`,
  ],
  [
    "    if (destination.origin !== target.origin || destination.protocol !== 'http:' || destination.username || destination.password) {\n      response.writeHead(403).end(); return\n    }",
    `    const hasBody = request.headers['transfer-encoding'] !== undefined || (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0')
    if(!credentialHeadersAllowed(request.headers)){credentialViolations++;permission?.deny();recordDenial();response.writeHead(403).end();return}
    if (!permits(destination.href,request.method,hasBody)) {
      if(permission && request.headers[GRANT_HEADER]) permission.deny()
      if(secure)denyScoped();else recordDenial(); response.writeHead(403).end(); return
    }
    let authorizedBody
    if(permission){
      if(isReadMethod(request.method)){
        if(request.headers[GRANT_HEADER]!==undefined){permission.deny();recordDenial();response.writeHead(403).end();return}
      }else{
        authorizedBody=await permission.consume(request,destination)
        if(authorizedBody===undefined){recordDenial();if(!response.destroyed)response.writeHead(403).end();return}
      }
    }`,
  ],
  [
    "    delete headers['proxy-connection']",
    "    delete headers['proxy-connection']\n    delete headers[GRANT_HEADER]\n    if(authorizedBody!==undefined){delete headers['transfer-encoding'];headers['content-length']=String(authorizedBody.length)}",
  ],
  [
    '    request.pipe(upstream)',
    '    if(authorizedBody!==undefined)upstream.end(authorizedBody);else request.pipe(upstream)',
  ],
  [
    '    const upstream = http.request(destination, { method: request.method, headers, timeout: timeoutMs }, received => {',
    `    if (['GET','HEAD'].includes(request.method)) proxiedReadAttempts++; else proxiedMutationAttempts++;
    const upstream = (httpsMode?https:http).request(destination, { method: request.method, headers, timeout: timeoutMs,
      ...(httpsMode?{ca:tlsMaterial.ca,rejectUnauthorized:true,agent:false,checkServerIdentity:(host,certificate)=>{
        const problem=require('node:tls').checkServerIdentity(host,certificate)
        if(problem)return problem
        const actual=certificate.raw&&require('node:crypto').createHash('sha256').update(certificate.raw).digest('hex')
        if(actual!==tlsMaterial.leafHash)return Error('Owned fixture TLS leaf identity changed.')
      }}:{})
    }, received => {
      if(httpsMode){
        if(!received.socket?.encrypted||received.socket.authorized!==true){rejectTls();received.resume();response.writeHead(502).end();return}
        tlsVerifiedRequests++
        if(received.statusCode>=300&&received.statusCode<400){denyScoped();received.resume();response.writeHead(403).end();return}
      }`,
  ],
  [
    '      response.writeHead(received.statusCode, received.headers)',
    `      // Credential-protected writes never authorize a redirect successor,
      // including a same-origin GET after 302/303. No Location reaches Chromium.
      if(protectedCredential && authorizedBody!==undefined && received.statusCode>=300 && received.statusCode<400){
        credentialViolations++; permission?.deny(); recordDenial();
        received.resume(); response.writeHead(403).end(); return
      }
      response.writeHead(received.statusCode, received.headers)`,
  ],
  [
    "    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end() })",
    "    upstream.on('error', () => { if(httpsMode)rejectTls(); if (!response.headersSent) response.writeHead(502); response.end() })",
  ],
  [
    '  })\n  const sockets = new Set()',
    `  }
  const handle=(request,response,secure)=>void forward(request,response,secure).catch(()=>{
    if(secure)denyScoped();else recordDenial();response.destroy()
  })
  const server=http.createServer((request,response)=>handle(request,response,false))
  const secureServer=httpsMode?https.createServer({key:tlsMaterial.key,cert:tlsMaterial.cert,minVersion:'TLSv1.2',ALPNProtocols:['http/1.1']},(request,response)=>handle(request,response,true)):undefined
  const sockets = new Set()`,
  ],
  [
    "  server.on('upgrade', (_request, socket) => socket.destroy())",
    `  server.on('upgrade', (_request, socket) => { recordDenial(); socket.destroy() })
  if(secureServer){
    secureServer.on('secureConnection',track)
    secureServer.on('tlsClientError',(_error,socket)=>{rejectTls();socket.destroy()})
    secureServer.on('upgrade',(_request,socket)=>{denyScoped();socket.destroy()})
    secureServer.on('clientError',(_error,socket)=>{denyScoped();socket.destroy()})
  }`,
  ],
  [
    `  server.on('connect', (request, socket, head) => {
    if (target.protocol !== 'https:' || request.url.toLowerCase() !== (target.hostname + ':' + (target.port || '443')).toLowerCase()) {
      socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n')
      return
    }
    const upstream = net.connect(Number(target.port || '443'), target.hostname.replace(/^\\[|\\]$/g, ''), () => {
      socket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    track(upstream)
    socket.on('close', () => upstream.destroy())
    upstream.on('close', () => socket.destroy())
  })`,
    `  server.on('connect', (_request, socket, head) => {
    if(!secureServer||_request.url!==target.host){
      recordDenial();socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n');return
    }
    // The owned leaf is verified by Chromium. Never tunnel encrypted bytes
    // directly to the target: every decrypted HTTP request enters forward().
    socket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n')
    if(head.length)socket.unshift(head)
    secureServer.emit('connection',socket)
  })`,
  ],
  ['    close: async () => {', '    close: async () => {\n      permission?.close()'],
  [
    '  return {\n    args:',
    '  return {\n    permits, recordDenial, denials:()=>blocked, mutationAllowed:allowChanges, permission, protectCredentials, clearCredentialMaterial, httpsMode, tlsTrustHash:tlsMaterial?.trustHash, stats:()=>({proxiedReadAttempts,proxiedMutationAttempts,blocked,credentialViolations,scopedWireDenials,tlsVerifiedRequests,tlsRejectedRequests}),\n    args:',
  ],
].reduce((source, [from, to]) => replaceOnce(source, from, to), chromiumOriginGuard)

export const playwrightOriginPolicySource = `// appraise-native-policy: http-loopback-origin-method-v1
// appraise-native-per-request-permission: v1
${nativeCredentialLoginMarker}
${playwrightHttpsPolicyMarker}
${playwrightDirectHttpsMarker}
${playwrightHttpsTransportSource}
${playwrightPermissionSource}
${proxySource}
${playwrightDirectHttpsSource}

async function guardContext(context,policy,use,testInfo) {
  // Browser-process background traffic is independently blocked by the proxy,
  // not falsely attributed to a case. Context request events include redirects.
  const before=policy.stats()
  const permissionBefore=policy.permission?.snapshot()
  const caseIds=testInfo.annotations.filter(a=>a.type==='appraise.caseId')
  if(caseIds.length!==1||typeof caseIds[0].description!=='string'||!caseIds[0].description)
    throw Error('Managed native policy lacks an exact case identity.')
  const caseId=caseIds[0].description
  const observedRequests=new WeakMap()
  let continuedReadRequests=0,continuedMutationRequests=0,deniedRequests=0
  function observe(request) {
    if(observedRequests.has(request)) return observedRequests.get(request)
    let allowed=false
    try { allowed=policy.permits(request.url(),request.method(),!!request.postDataBuffer()?.length) }
    catch { /* Fail closed. */ }
    observedRequests.set(request,allowed)
    if(!allowed){deniedRequests++;policy.permission?.deny()}
    else if(['GET','HEAD'].includes(request.method()))continuedReadRequests++
    else if(!policy.permission)continuedMutationRequests++
    return allowed
  }
  context.on('request', observe)
  await context.route('**/*',async route=>{
    if(!observe(route.request())){
      await route.abort('blockedbyclient').catch(()=>{})
      return
    }
    if(policy.permission&&!isReadMethod(route.request().method())){
      const headers=await route.request().allHeaders().catch(()=>undefined)
      const grant=headers&&await policy.permission.authorize(route.request(),headers)
      if(!grant){if(!headers)policy.permission.deny();deniedRequests++;await route.abort('blockedbyclient').catch(()=>{});return}
      continuedMutationRequests++
      try{await route.continue({headers:{...headers,[GRANT_HEADER]:grant}})}
      catch{policy.permission.deny()}
      return
    }
    // Every HTTP hop, including redirects bypassing route(), is independently
    // enforced by the owner-scoped Chromium forward proxy.
    await route.continue().catch(()=>{})
  })
  await context.routeWebSocket('**/*',async socket=>{
    deniedRequests++;policy.permission?.deny()
    await socket.close({code:1008,reason:'Managed native browser policy'})
  })
  try { await use(context) }
  finally {
    // Close before reading counts; do not mark a failed close as success.
    let closeFailure
    try { await context.close() } catch(error){closeFailure=error}
    policy.clearCredentialMaterial()
    const after=policy.stats()
    deniedRequests+=after.credentialViolations-before.credentialViolations
    if(policy.httpsMode)deniedRequests+=after.scopedWireDenials-before.scopedWireDenials
    const permissionAfter=policy.permission?.snapshot()
    const permissionReceipt=permissionBefore&&permissionAfter?{
      permissionMode:'per-request-v1',
      permissionRequests:permissionAfter.requests-permissionBefore.requests,
      permissionApprovals:permissionAfter.approvals-permissionBefore.approvals,
      permissionConsumes:permissionAfter.consumes-permissionBefore.consumes,
      permissionViolations:permissionAfter.violations-permissionBefore.violations,
      permissionRequestIds:permissionAfter.requestIds.slice(permissionBefore.requestIds.length),
      permissionConsumedIds:permissionAfter.consumedIds.slice(permissionBefore.consumedIds.length),
    }:undefined
    if(permissionReceipt)deniedRequests+=permissionReceipt.permissionViolations
    if(policy.httpsMode&&after.tlsVerifiedRequests===before.tlsVerifiedRequests)deniedRequests++
    testInfo.annotations.push({type:'appraise.policyReceipt',description:JSON.stringify({
      version:'1',scope:policy.httpsMode?(permissionReceipt?'https-loopback-per-request-v1':'https-loopback-origin-method-v1'):(permissionReceipt?'http-loopback-per-request-v1':'http-loopback-origin-method-v1'),caseId,mutationAllowed:policy.mutationAllowed,
      continuedReadRequests,continuedMutationRequests,deniedRequests,
      proxiedReadAttempts:after.proxiedReadAttempts-before.proxiedReadAttempts,
      proxiedMutationAttempts:after.proxiedMutationAttempts-before.proxiedMutationAttempts,
      unscopedWireDenials:after.blocked-before.blocked,...permissionReceipt,
      ...(policy.httpsMode?{tlsTrustHash:policy.tlsTrustHash,tlsVerifiedRequests:after.tlsVerifiedRequests-before.tlsVerifiedRequests,tlsRejectedRequests:after.tlsRejectedRequests-before.tlsRejectedRequests}:{}),
    })})
    if(deniedRequests){
      testInfo.annotations.push({type:'appraise.policyDenied',description:'managed-origin-method'})
      throw Error('Managed native browser request denied by origin or method policy.')
    }
    if(closeFailure)throw Error('Managed native case context did not close cleanly.')
  }
}
module.exports = {startOriginProxy,guardContext,startDirectHttpsTransport,guardDirectHttpsContext}
`
