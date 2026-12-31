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
  let blocked=0
  const recordDenial=()=>{blocked++}
  const allowedMethods=new Set(allowChanges?['GET','HEAD','POST','PUT','PATCH','DELETE']:['GET','HEAD'])
  function permits(raw,method,hasBody=false) {
    try { const url=new URL(raw); return url.protocol==='http:' && url.origin===target.origin && !url.username && !url.password && allowedMethods.has(method) && (!['GET','HEAD'].includes(method)||!hasBody) }
    catch { return false }
  }`,
  ],
  [
    '    try { destination = new URL(request.url) } catch { response.writeHead(400).end(); return }',
    '    try { destination = new URL(request.url) } catch { recordDenial(); response.writeHead(400).end(); return }',
  ],
  [
    "    if (destination.origin !== target.origin || destination.protocol !== 'http:' || destination.username || destination.password) {\n      response.writeHead(403).end(); return\n    }",
    `    const hasBody = request.headers['transfer-encoding'] !== undefined || (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0')
    if (!permits(destination.href,request.method,hasBody)) {
      recordDenial(); response.writeHead(403).end(); return
    }`,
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
  ['  return {\n    args:', '  return {\n    permits, recordDenial, denials:()=>blocked,\n    args:'],
].reduce((source, [from, to]) => replaceOnce(source, from, to), chromiumOriginGuard)

export const playwrightOriginPolicySource = `// appraise-native-policy: http-loopback-origin-method-v1
${proxySource}

async function guardContext(context,policy,use,testInfo) {
  // Browser-process background traffic is still blocked by the proxy, but is
  // not falsely attributed to the reviewed case. Individual BrowserContext
  // request events also include redirected requests that route() may miss.
  let contextDenied=false
  const deny=()=>{contextDenied=true}
  function allowedRequest(request) {
    try { return policy.permits(request.url(),request.method(),!!request.postDataBuffer()?.length) }
    catch { return false }
  }
  context.on('request', request=>{if(!allowedRequest(request))deny()})
  await context.route('**/*',async route=>{
    if(!allowedRequest(route.request())){
      deny()
      await route.abort('blockedbyclient').catch(()=>{})
      return
    }
    // Every HTTP hop, including redirects bypassing the route, still goes
    // through the independently enforced Chromium forward proxy.
    await route.continue().catch(()=>{})
  })
  await context.routeWebSocket('**/*',async socket=>{
    deny()
    await socket.close({code:1008,reason:'Managed native browser policy'})
  })
  try { await use(context) }
  finally {
    // Shut down the case context before examining its denial receipt so page
    // timers cannot start another unobserved request after a passing verdict.
    await context.close()
    if(contextDenied){
      testInfo.annotations.push({type:'appraise.policyDenied',description:'managed-origin-method'})
      throw Error('Managed native browser request denied by origin or method policy.')
    }
  }
}
module.exports = {startOriginProxy,guardContext}
`
