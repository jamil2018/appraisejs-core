/** The managed broker and HTTP wire grant run only in the owned Node worker.
 * Browser/page code never receives the broker token. The one-use wire token
 * is stripped by the forward proxy and bound to exact request bytes.
 */
export const playwrightPermissionSource = `const { randomUUID: permissionUUID, createHash: permissionHash } = require('node:crypto')
const { existsSync: permissionFileExists } = require('node:fs')
const permissionNet = require('node:net')
const GRANT_HEADER='x-appraise-native-permission-grant'
const DEFAULT_BROKER_TIMEOUT=2000
const WIRE_TIMEOUT=1500
const MAX_PERMISSION_BODY=2048
const isReadMethod=method=>['GET','HEAD'].includes(method)
const bodyHash=bytes=>permissionHash('sha256').update(bytes).digest('hex')
const cancelledPermissionRun=()=>!!process.env.APPRAISE_NATIVE_CANCEL_FILE&&permissionFileExists(process.env.APPRAISE_NATIVE_CANCEL_FILE)

function requestBrokerPermission(socketPath,token,request,signal,brokerTimeout) {
  return new Promise(resolve=>{
    let settled=false,response=''
    const socket=permissionNet.createConnection({path:socketPath})
    const timer=setTimeout(()=>finish(false),brokerTimeout)
    const poll=setInterval(()=>{if(cancelledPermissionRun())finish(false)},50)
    const abort=()=>finish(false)
    function finish(allowed){
      if(settled)return
      settled=true;clearTimeout(timer);clearInterval(poll)
      signal.removeEventListener('abort',abort);socket.destroy()
      resolve(allowed&&!signal.aborted&&!cancelledPermissionRun())
    }
    signal.addEventListener('abort',abort,{once:true})
    if(signal.aborted||cancelledPermissionRun())return finish(false)
    socket.setEncoding('utf8')
    socket.on('connect',()=>socket.write(JSON.stringify({version:1,token,...request})+'\\n'))
    socket.on('data',chunk=>{response+=chunk;if(response.length>1024)finish(false)})
    socket.on('error',()=>finish(false))
    socket.on('end',()=>{
      try{
        if(!response.endsWith('\\n')||response.indexOf('\\n')!==response.length-1)return finish(false)
        const answer=JSON.parse(response)
        finish(!!answer&&Object.keys(answer).length===3&&answer.version===1&&answer.requestId===request.requestId&&answer.answer==='ALLOWED')
      }catch{finish(false)}
    })
    socket.on('close',()=>finish(false))
  })
}

function createPermissionGate(origin,allowChanges) {
  const mode=process.env.APPRAISE_NATIVE_PERMISSION_MODE
  if(!mode)return undefined
  if(mode!=='per-request-v1'||process.env.APPRAISE_NATIVE_POLICY!=='1'||!allowChanges||process.platform==='win32')
    throw Error('Native per-request permission requires explicit managed mutation scope.')
  const socketPath=process.env.APPRAISE_NATIVE_PERMISSION_SOCKET
  const token=process.env.APPRAISE_NATIVE_PERMISSION_TOKEN
  if(!socketPath||!token||!/^[A-Za-z0-9_-]{32,128}$/.test(token))
    throw Error('Native per-request permission broker is unavailable.')
  const brokerTimeout=Number(process.env.APPRAISE_NATIVE_PERMISSION_WAIT_MS||DEFAULT_BROKER_TIMEOUT)
  if(!Number.isSafeInteger(brokerTimeout)||brokerTimeout<200||brokerTimeout>600000)
    throw Error('Native permission wait is outside its bounded interval.')
  let active,requests=0,approvals=0,consumes=0,violations=0
  const requestIds=[],consumedIds=[]
  const httpsRequestedCases=new Set()
  function snapshot(){return {requests,approvals,consumes,violations,requestIds:[...requestIds],consumedIds:[...consumedIds]}}
  function settle(state,ok){if(state?.settled)return;if(state){state.settled=true;state.settle?.(ok)}}
  function deny(state=active){
    violations++
    if(state&&!state.denied){state.denied=true;state.controller.abort();state.grant=undefined;settle(state,false)}
  }
  function begin(caseId,stepId,action) {
    if(active||!caseId||!stepId||!action?.id||!action.version||!action.definitionHash)throw Error('Native permission Action scope is invalid.')
    const state={caseId,stepId,action,controller:new AbortController(),used:false,settled:false,denied:false,grant:undefined,pending:undefined,settle:undefined}
    active=state
    return {finish:async()=>{
      try{
        // A click may return just before its browser request event is emitted.
        // A bounded Action-owned collection window is not a background grant.
        await new Promise(resolve=>setTimeout(resolve,50))
        if(state.pending){
          let timer
          try{
            const done=await Promise.race([state.pending,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),brokerTimeout+WIRE_TIMEOUT+250)})])
            if(!done&&!state.denied)deny(state)
          }finally{clearTimeout(timer)}
        }
        if(state.denied||cancelledPermissionRun())throw Error('Native per-request mutation permission was not completed.')
      }finally{state.controller.abort();state.grant=undefined;if(active===state)active=undefined}
    }}
  }
  function reviewableRequest(url,method,body,headers){
    return url.origin===origin&&['POST','PUT','PATCH','DELETE'].includes(method)&&!url.username&&!url.password&&!url.hash&&
      /^\\/[A-Za-z0-9._/-]{0,160}$/.test(url.pathname)&&url.search.length<=300&&
      !/pass(?:word|code|phrase)|secret|token|credential|authorization|api[-_]?key|session[-_]?id|otp|pin/i.test(url.pathname+url.search)&&
      ![...url.searchParams].some(([key,value])=>!/^[A-Za-z0-9_.-]{1,40}$/.test(key)||!/^[A-Za-z0-9 ._+@/-]{0,100}$/.test(value)||/pass(?:word|code|phrase)|secret|token|credential|authorization|api[-_]?key|session[-_]?id|otp|pin/i.test(key+'='+value))&&
      body.length<=MAX_PERMISSION_BODY&&(!body.length||['text/plain','application/json','application/x-www-form-urlencoded'].includes((headers['content-type']||'').split(';')[0].trim().toLowerCase()))&&
      !headers[GRANT_HEADER]
  }
  async function authorize(request,headers) {
    const state=active
    if(!state||state.used||state.denied||cancelledPermissionRun()){deny(state);return undefined}
    state.used=true
    state.pending=new Promise(resolve=>{state.settle=resolve})
    let url,body
    try{url=new URL(request.url());body=request.postDataBuffer()||Buffer.alloc(0)}
    catch{deny(state);return undefined}
    if(!reviewableRequest(url,request.method(),body,headers)){deny(state);return undefined}
    // First owned HTTPS qualification permits just one write request per case,
    // even if an artifact asks for a second distinct Action or the broker would grant it.
    if(origin.startsWith('https://')){
      if(httpsRequestedCases.has(state.caseId)){deny(state);return undefined}
      httpsRequestedCases.add(state.caseId)
    }
    const requestId=permissionUUID()
    requests++;requestIds.push(requestId)
    const allowed=await requestBrokerPermission(socketPath,token,{requestId,caseId:state.caseId,stepId:state.stepId,origin,method:request.method(),path:url.pathname+url.search},state.controller.signal,brokerTimeout)
    if(!allowed||active!==state||state.denied||cancelledPermissionRun()){if(!state.denied)deny(state);return undefined}
    approvals++
    const grant={value:permissionUUID(),requestId,url:url.href,method:request.method(),digest:bodyHash(body),state}
    state.grant=grant
    return grant.value
  }
  async function consume(request,destination) {
    const state=active
    const grant=state?.grant
    const supplied=request.headers[GRANT_HEADER]
    if(!state||state.denied||!grant||grant.value!==supplied||grant.state!==state||grant.url!==destination.href||grant.method!==request.method||cancelledPermissionRun()){
      deny(state);return undefined
    }
    // Reserve atomically before awaiting the request body; concurrent replay
    // sees no live token and invalidates the active Action.
    state.grant=undefined
    let body
    try{
      const chunks=[];let size=0
      for await(const chunk of request){size+=chunk.length;if(size>MAX_PERMISSION_BODY)throw Error('Body bound');chunks.push(chunk)}
      body=Buffer.concat(chunks)
    }catch{deny(state);return undefined}
    if(active!==state||state.denied||cancelledPermissionRun()||bodyHash(body)!==grant.digest){if(!state.denied)deny(state);return undefined}
    consumes++;consumedIds.push(grant.requestId)
    settle(state,true)
    return body
  }
  // Direct HTTPS fulfills the browser response, so never forge a browser wire
  // header or IncomingMessage. Consume the exact in-worker grant immediately
  // before the one owned upstream request; the direct receipt records that attempt.
  function consumeDirect(value,destination,method,body) {
    const state=active,grant=state?.grant
    if(!state||state.denied||!grant||grant.value!==value||grant.state!==state||
      grant.url!==destination.href||grant.method!==method||bodyHash(body)!==grant.digest||cancelledPermissionRun()){
      deny(state);return false
    }
    state.grant=undefined
    consumes++;consumedIds.push(grant.requestId);settle(state,true)
    return true
  }
  return {begin,authorize,consume,consumeDirect,deny,snapshot,close:()=>{if(active){active.controller.abort();settle(active,false);active=undefined}}}
}
`
