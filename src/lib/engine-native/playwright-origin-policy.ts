import { playwrightPermissionSource } from './playwright-per-request-permission'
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
  if(target.protocol!=='http:' || target.hostname!=='127.0.0.1' || !target.port || target.username || target.password || target.search || target.hash)
    throw Error('Managed native origin policy currently requires an explicit HTTP loopback environment.')
  let blocked=0, proxiedReadAttempts=0, proxiedMutationAttempts=0, credentialViolations=0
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
  const allowedMethods=new Set(allowChanges?['GET','HEAD','POST','PUT','PATCH','DELETE']:['GET','HEAD'])
  function permits(raw,method,hasBody=false) {
    try { const url=new URL(raw); return url.protocol==='http:' && url.origin===target.origin && !url.username && !url.password && !containsCredential(url.href) && allowedMethods.has(method) && (!['GET','HEAD'].includes(method)||!hasBody) }
    catch { return false }
  }`,
  ],
  [
    '  const server = http.createServer((request, response) => {',
    '  const server = http.createServer(async (request, response) => {',
  ],
  [
    '    try { destination = new URL(request.url) } catch { response.writeHead(400).end(); return }',
    '    try { destination = new URL(request.url) } catch { recordDenial(); response.writeHead(400).end(); return }',
  ],
  [
    "    if (destination.origin !== target.origin || destination.protocol !== 'http:' || destination.username || destination.password) {\n      response.writeHead(403).end(); return\n    }",
    `    const hasBody = request.headers['transfer-encoding'] !== undefined || (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0')
    if(!credentialHeadersAllowed(request.headers)){credentialViolations++;permission?.deny();recordDenial();response.writeHead(403).end();return}
    if (!permits(destination.href,request.method,hasBody)) {
      if(permission && request.headers[GRANT_HEADER]) permission.deny()
      recordDenial(); response.writeHead(403).end(); return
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
    "    if (['GET','HEAD'].includes(request.method)) proxiedReadAttempts++; else proxiedMutationAttempts++;\n    const upstream = http.request(destination, { method: request.method, headers, timeout: timeoutMs }, received => {",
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
    "  server.on('upgrade', (_request, socket) => socket.destroy())",
    "  server.on('upgrade', (_request, socket) => { recordDenial(); socket.destroy() })",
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
    "  server.on('connect', (_request, socket) => { recordDenial(); socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n') })",
  ],
  ['    close: async () => {', '    close: async () => {\n      permission?.close()'],
  [
    '  return {\n    args:',
    '  return {\n    permits, recordDenial, denials:()=>blocked, mutationAllowed:allowChanges, permission, protectCredentials, clearCredentialMaterial, stats:()=>({proxiedReadAttempts,proxiedMutationAttempts,blocked,credentialViolations}),\n    args:',
  ],
].reduce((source, [from, to]) => replaceOnce(source, from, to), chromiumOriginGuard)

export const playwrightOriginPolicySource = `// appraise-native-policy: http-loopback-origin-method-v1
// appraise-native-per-request-permission: v1
${nativeCredentialLoginMarker}
${playwrightPermissionSource}
${proxySource}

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
    testInfo.annotations.push({type:'appraise.policyReceipt',description:JSON.stringify({
      version:'1',scope:permissionReceipt?'http-loopback-per-request-v1':'http-loopback-origin-method-v1',caseId,mutationAllowed:policy.mutationAllowed,
      continuedReadRequests,continuedMutationRequests,deniedRequests,
      proxiedReadAttempts:after.proxiedReadAttempts-before.proxiedReadAttempts,
      proxiedMutationAttempts:after.proxiedMutationAttempts-before.proxiedMutationAttempts,
      unscopedWireDenials:after.blocked-before.blocked,...permissionReceipt,
    })})
    if(deniedRequests){
      testInfo.annotations.push({type:'appraise.policyDenied',description:'managed-origin-method'})
      throw Error('Managed native browser request denied by origin or method policy.')
    }
    if(closeFailure)throw Error('Managed native case context did not close cleanly.')
  }
}
module.exports = {startOriginProxy,guardContext}
`
