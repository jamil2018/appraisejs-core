/** Optional managed-run Unix socket protocol. No-op signalling when exported source has no socket. */
export const seleniumLifecycleSource = `// AppraiseJS optional managed lifecycle signalling. Native WebDriver execution stays intact.
const {randomUUID} = require('node:crypto')
const net = require('node:net')
const fs = require('node:fs')

function signal(socketPath, type, id, token) {
  return new Promise((resolve, reject) => {
    let settled = false
    let received = ''
    const socket = net.createConnection({path: socketPath})
    const done = error => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    socket.setTimeout(5000)
    socket.on('connect', () => socket.write(JSON.stringify({type,id,...(token?{token}:{})}) + '\\n'))
    socket.on('error', error => done(error))
    socket.on('timeout', () => done(new Error('Managed lifecycle acknowledgement timed out')))
    socket.on('close', () => done(new Error('Managed lifecycle acknowledgement missing')))
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      received += chunk
      if (Buffer.byteLength(received) > 4096) return done(new Error('Managed lifecycle response too large'))
    })
    socket.on('end', () => {
      const newline = received.indexOf('\\n')
      try {
        if(newline === -1 || newline !== received.length-1) throw new Error('Managed lifecycle response is not one complete line')
        const acknowledgement = JSON.parse(received.slice(0,newline))
        if (!acknowledgement || acknowledgement.type !== 'ack' || acknowledgement.id !== id ||
            Object.keys(acknowledgement).length !== 2)
          throw new Error('Invalid managed lifecycle acknowledgement')
        done()
      } catch (error) { done(error) }
    })
  })
}

function createBrowserLifecycle() {
  const socketPath = process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET
  const id = randomUUID()
  const token=process.platform==='win32'&&process.env.APPRAISE_NATIVE_LIFECYCLE_TOKEN
  if(socketPath&&process.platform==='win32'&&(!token||process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION!=='1'))throw Error('Managed Windows lifecycle capability missing.')
  let launched = false
  let closed = false
  return {
    async launch() {
      if (launched) throw new Error('Duplicate lifecycle launch')
      if (socketPath) await signal(socketPath,'launch',id,token)
      launched = true
    },
    async closed() {
      if (!launched || closed) throw new Error('Unmatched lifecycle close')
      if (socketPath) await signal(socketPath,'closed',id,token)
      closed = true
    },
  }
}
// The optional private sentinel is supplied only to managed runs. Exported tests retain these same bytes.
function createCancellation() {
  const filename = process.env.APPRAISE_NATIVE_CANCEL_FILE
  const controller = new AbortController()
  const poll = () => {
    if (filename && fs.existsSync(filename) && !controller.signal.aborted)
      controller.abort(new Error('Managed native Selenium run was cancelled'))
  }
  const timer = filename ? setInterval(poll, 50) : undefined
  poll()
  return {
    signal: controller.signal,
    check() { poll(); controller.signal.throwIfAborted() },
    stop() { if (timer) clearInterval(timer); if (!controller.signal.aborted) controller.abort(new Error('Native Selenium case finished')) },
    async step(action) {
      poll()
      controller.signal.throwIfAborted()
      if (!filename) return action()
      let abort
      const cancelled = new Promise((_,reject) => {
        abort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort',abort,{once:true})
      })
      try {
        const result = await Promise.race([Promise.resolve().then(action),cancelled])
        poll()
        controller.signal.throwIfAborted()
        return result
      } finally {
        controller.signal.removeEventListener('abort',abort)
      }
    },
  }
}
// ChromeDriver serializes classic WebDriver commands. A blocked navigation
// would otherwise queue QUIT behind it. CDP cancellation is a separate owned
// browser transport, used only after the managed stop sentinel was observed.
// Test interactions are still ordinary native WebDriver commands.
async function stopOwnedChromeLoading(driver) {
  const caps=await driver.getCapabilities()
  if(caps.get('browserName')!=='chrome')throw new Error('Managed navigation interruption requires owned Chrome')
  const debuggerAddress=caps.get('goog:chromeOptions')?.debuggerAddress
  if(typeof debuggerAddress!=='string')throw new Error('Owned Chrome debugger address missing')
  const endpoint=new URL('http://'+debuggerAddress)
  const loopback=hostname=>['localhost','127.0.0.1','[::1]'].includes(hostname)
  if(!loopback(endpoint.hostname)||!endpoint.port||endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash)
    throw new Error('Refusing a non-loopback Chrome debugger endpoint')
  const response=await fetch(new URL('/json/version',endpoint),{redirect:'error',signal:AbortSignal.timeout(1500)})
  if(!response.ok)throw new Error('Owned Chrome debugger is unavailable')
  const raw=await response.text()
  if(raw.length>16384)throw new Error('Invalid Chrome debugger metadata')
  const websocket=new URL(JSON.parse(raw).webSocketDebuggerUrl)
  if(websocket.protocol!=='ws:'||!loopback(websocket.hostname)||websocket.port!==endpoint.port||
     websocket.username||websocket.password||websocket.search||websocket.hash||!(websocket.pathname.startsWith('/devtools/browser/')&&/^[A-Za-z0-9-]+$/.test(websocket.pathname.slice('/devtools/browser/'.length))))
    throw new Error('Chrome debugger websocket differs from the owned session endpoint')
  const socket=new WebSocket(websocket)
  const pending=new Map()
  let next=0
  const rejectAll=error=>{for(const job of pending.values()){clearTimeout(job.timer);job.reject(error)}pending.clear()}
  socket.addEventListener('message',event=>{
    let reply
    try {reply=JSON.parse(event.data)} catch {return rejectAll(new Error('Invalid Chrome debugger reply'))}
    const job=pending.get(reply.id)
    if(!job)return
    pending.delete(reply.id);clearTimeout(job.timer)
    if(reply.error)job.reject(new Error('Chrome cancellation command rejected: '+String(reply.error.message??'error')))
    else job.resolve(reply.result)
  })
  socket.addEventListener('error',()=>rejectAll(new Error('Owned Chrome debugger error')))
  socket.addEventListener('close',()=>rejectAll(new Error('Owned Chrome debugger closed')))
  const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const id=++next
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Chrome cancellation command timed out'))},1000)
    pending.set(id,{resolve,reject,timer})
    try{socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))}
    catch(error){pending.delete(id);clearTimeout(timer);reject(error)}
  })
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Owned Chrome debugger connection timed out')),1000)
      socket.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true})
      socket.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Owned Chrome debugger connection failed'))},{once:true})
    })
    const {targetInfos}=await send('Target.getTargets')
    const pages=targetInfos.filter(target=>target.type==='page')
    if(!pages.length||pages.length>128)throw new Error('Unexpected owned Chrome page targets')
    const attempts=await Promise.allSettled(pages.map(async target=>{
      const attached=await send('Target.attachToTarget',{targetId:target.targetId,flatten:true})
      await send('Page.stopLoading',{},attached.sessionId)
    }))
    if(attempts.some(result=>result.status==='rejected'))throw new Error('Chrome could not interrupt every loading page')
  }finally{socket.close()}
}
module.exports = {createBrowserLifecycle,createCancellation,stopOwnedChromeLoading}
`
