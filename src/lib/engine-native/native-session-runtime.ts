/** Shared runtime custody for exact native browser session resources.
 * No runtime source generation, disk storageState, credential log, external
 * origin proxy tunnel, or browser/profile attachment. The reviewed suite
 * supplies opaque identity references; values are injected only at invocation.
 */
export const nativeSessionRuntimeSource = String.raw`// appraise-native-session-resources: v1
const http=require('node:http')
const {existsSync}=require('node:fs')
const SAFE='Native session resource execution failed.'
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const identityRef=/^[A-Z][A-Z0-9_]{0,31}$/
const credentialValue=value=>typeof value==='string'&&value.length>0&&value.length<=4096&&![...value].some(ch=>{const n=ch.codePointAt(0);return n<32||n===127||n>=0xe000&&n<=0xf8ff||n>0xffff})
function targetURL(){
  const target=new URL(process.env.APPRAISE_BASE_URL)
  // First qualified transport is deliberately scoped to the owned HTTP fixture.
  if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||target.username||target.password||target.search||target.hash)throw Error(SAFE)
  return target
}
function cancellationCheck(){
  if(process.env.APPRAISE_NATIVE_CANCEL_FILE&&existsSync(process.env.APPRAISE_NATIVE_CANCEL_FILE))throw Error(SAFE)
}
function preflight(refs){
  cancellationCheck()
  const target=targetURL()
  if(process.env.APPRAISE_NATIVE_SESSION_APPROVED_ORIGIN!==target.origin||
    process.env.APPRAISE_NATIVE_SESSION_APPROVED_TARGET!==target.href)throw Error(SAFE)
  if(['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','GLOBAL_AGENT_HTTP_PROXY','NODE_USE_ENV_PROXY'].some(key=>process.env[key])||
    Object.keys(process.env).some(key=>key.startsWith('APPRAISE_NATIVE_API_CLIENT_')))throw Error(SAFE)
  if(process.env.APPRAISE_ALLOW_CHANGES!=='true'||process.env.APPRAISE_NATIVE_POLICY||process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||
    process.env.APPRAISE_NATIVE_PERMISSION_MODE||process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY||
    process.env.SELENIUM_REMOTE_URL||['DEBUG','NODE_DEBUG','SELENIUM_DEBUG','CHROMEDRIVER_VERBOSE','CHROME_LOG_FILE','PWDEBUG','PLAYWRIGHT_DEBUG','NODE_OPTIONS'].some(k=>process.env[k])||
    process.execArgv.some(arg=>/^(?:--inspect|--cpu-prof|--heap-prof|--report|--trace)/.test(arg)))throw Error(SAFE)
  // Identical reference set explicitly approved at ordinary run/export invocation.
  let approved
  try{approved=JSON.parse(process.env.APPRAISE_NATIVE_SESSION_APPROVED_REFS)}catch{throw Error(SAFE)}
  if(!Array.isArray(approved)||!exact(approved,refs)||new Set(refs).size!==refs.length||refs.some(ref=>!identityRef.test(ref)))throw Error(SAFE)
  const identityKeys=refs.flatMap(ref=>['APPRAISE_NATIVE_IDENTITY_'+ref+'_USERNAME','APPRAISE_NATIVE_IDENTITY_'+ref+'_PASSWORD']).sort()
  const ambientIdentityKeys=Object.keys(process.env).filter(key=>key.startsWith('APPRAISE_NATIVE_IDENTITY_')).sort()
  if(!exact(identityKeys,ambientIdentityKeys))throw Error(SAFE)
  for(const ref of refs)credential(ref)
}
function credential(ref){
  if(!identityRef.test(ref))throw Error(SAFE)
  const username=process.env['APPRAISE_NATIVE_IDENTITY_'+ref+'_USERNAME'],password=process.env['APPRAISE_NATIVE_IDENTITY_'+ref+'_PASSWORD']
  if(!credentialValue(username)||!credentialValue(password))throw Error(SAFE)
  return {username,password}
}
// Never inherit arbitrary environment or identity values in native browser/driver child processes.
function childEnv(){
  return Object.fromEntries(['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL','SystemRoot','SYSTEMROOT','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA']
    .flatMap(name=>process.env[name]===undefined?[]:[[name,process.env[name]]]))
}
function pathOf(origin,raw){
  if(typeof raw!=='string'||!raw)throw Error(SAFE)
  const value=new URL(raw,origin)
  if(value.origin!==origin||value.username||value.password||value.hash)throw Error(SAFE)
  return value
}
function expectedPath(origin,raw,expected){
  const value=pathOf(origin,raw)
  if(value.pathname!==expected||value.search)throw Error(SAFE)
}
function stripHeaders(headers){
  const prohibited=new Set(['connection','proxy-connection','proxy-authenticate','proxy-authorization','keep-alive','te','trailer','transfer-encoding','upgrade','expect'])
  const connection=String(headers.connection??'').toLowerCase().split(',').map(x=>x.trim())
  for(const name of connection)prohibited.add(name)
  return Object.fromEntries(Object.entries(headers).filter(([name])=>!prohibited.has(name.toLowerCase())))
}
const safeError=()=>Error(SAFE)
async function body(request,max){
  const declared=String(request.headers['content-length']??'')
  if(!/^[0-9]{1,6}$/.test(declared)||Number(declared)>max||request.headers['transfer-encoding']||request.headers.expect)throw safeError()
  const buffers=[];let bytes=0
  for await(const piece of request){bytes+=piece.length;if(bytes>max)throw safeError();buffers.push(piece)}
  if(bytes!==Number(declared))throw safeError()
  return Buffer.concat(buffers)
}
async function createSessionProxy(target){
  const origin=target.origin
  const sockets=new Set(),upstreams=new Set()
  let invalid=false,ticket=null,closed=false,reads=0,authWrites=0
  function refuse(request,response,violation=false){
    if(violation)invalid=true
    request.resume()
    if(!response.headersSent)response.writeHead(403,{'content-type':'text/plain','connection':'close'})
    response.end('Native session request refused.')
  }
  const handle=async(request,response)=>{
    request.on('error',()=>response.destroy())
    response.on('error',()=>request.destroy())
    let url
    try{cancellationCheck();url=new URL(request.url)}catch{return refuse(request,response,false)}
    if(url.origin!==origin)return refuse(request,response,false)
    if(closed||invalid||url.username||url.password||url.hash)return refuse(request,response,true)
    let payload
    const isAuth=request.method==='POST'
    if(isAuth){
      if(!ticket||ticket.used||ticket.pending||url.pathname!==ticket.contract.submitPath||url.search||
        String(request.headers['content-type']??'').split(';')[0]!=='application/x-www-form-urlencoded')return refuse(request,response,true)
      ticket.pending=true
      try{
        payload=await body(request,32768)
        const params=new URLSearchParams(payload.toString('utf8'))
        const keys=[...params.keys()].sort()
        const fields=[ticket.contract.usernameField,ticket.contract.passwordField].sort()
        if(!exact(keys,fields)||params.get(ticket.contract.usernameField)!==ticket.values.username||
          params.get(ticket.contract.passwordField)!==ticket.values.password)throw safeError()
        ticket.used=true;authWrites++
      }catch{return refuse(request,response,true)}
    }else{
      // Chromium can request its favicon while the exact login ticket is
      // armed. Terminate only this literal no-query request locally; no URL,
      // headers, cookie or body are forwarded to any target during typing.
      if(ticket&&!ticket.used&&['GET','HEAD'].includes(request.method)&&url.pathname==='/favicon.ico'&&!url.search&&
         Number(request.headers['content-length']??0)===0&&!request.headers['transfer-encoding']){
        request.resume();return response.writeHead(204,{'cache-control':'no-store','connection':'close'}).end()
      }
      if(!['GET','HEAD'].includes(request.method)||Number(request.headers['content-length']??0)!==0||request.headers['transfer-encoding']||
         ticket&&!ticket.used)return refuse(request,response,true)
      // Never permit known filled credentials in any reviewed URL or GET query.
      if(ticket){
        const candidate=url.pathname+url.search
        for(const value of Object.values(ticket.values))
          if(candidate.includes(value)||candidate.includes(encodeURIComponent(value))||
            [...url.searchParams].some(([k,v])=>k===value||v===value))return refuse(request,response,true)
      }
      reads++
    }
    const headers={...stripHeaders(request.headers),host:target.host}
    let upstream
    try{
      upstream=http.request({hostname:'127.0.0.1',port:Number(target.port),method:request.method,path:url.pathname+url.search,
        headers,agent:false},remote=>{
        remote.on('error',()=>response.destroy())
        remote.on('aborted',()=>response.destroy())
        if(isAuth){
          try{
            if(![302,303].includes(remote.statusCode))throw safeError()
            expectedPath(origin,remote.headers.location,ticket.contract.successPath)
            ticket.accepted=true
          }catch{remote.resume();return refuse(request,response,true)}
        }else if(remote.statusCode>=300&&remote.statusCode<400){
          try{if(!remote.headers.location)throw safeError();pathOf(origin,remote.headers.location)}catch{
            remote.resume();return refuse(request,response,true)
          }
        }
        response.writeHead(remote.statusCode,stripHeaders(remote.headers))
        remote.pipe(response)
      })
      upstreams.add(upstream)
      upstream.on('close',()=>upstreams.delete(upstream))
      upstream.on('error',()=>{if(!closed){invalid=true;if(!response.headersSent)response.writeHead(502);response.end()}})
      upstream.setTimeout(10000,()=>upstream.destroy())
      if(payload)upstream.end(payload);else upstream.end()
    }catch{return refuse(request,response,true)}
  }
  const server=http.createServer((request,response)=>void handle(request,response).catch(()=>refuse(request,response,true)))
  server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket))})
  for(const type of ['connect','upgrade'])server.on(type,(_request,socket)=>socket.destroy())
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  return {
    url:'http://127.0.0.1:'+server.address().port,
    arm(contract,values){cancellationCheck();if(ticket||invalid)throw safeError();ticket={contract,values,used:false,pending:false,accepted:false}},
    assertLogin(){cancellationCheck();if(invalid||!ticket?.used||!ticket.accepted||authWrites!==1)throw safeError()},
    check(){cancellationCheck();if(invalid||closed||reads>2000)throw safeError()},
    counts(){return {reads,authWrites}},
    async close(){
      if(closed)return
      closed=true;ticket=null
      for(const upstream of upstreams)upstream.destroy()
      for(const socket of sockets)socket.destroy()
      await new Promise(resolve=>server.close(resolve))
    },
  }
}
// Suite state is in the exact runner module only, never a file, browser profile
// or cross-artifact global user account. Only the named host-only auth cookie
// is retained, not arbitrary local/session storage or HTTP headers.
const suiteCookies=new Map()
const cookieKey=(origin,contract)=>JSON.stringify([origin,contract])
function checkedCookie(origin,contract,cookie){
  const hostname=new URL(origin).hostname
  if(!cookie||cookie.name!==contract.cookieName||typeof cookie.value!=='string'||cookie.value.length===0||cookie.value.length>4096||
    !/^[A-Za-z0-9._~+=/-]+$/.test(cookie.value)||cookie.domain!==hostname||cookie.path!=='/'||
    cookie.httpOnly!==true||cookie.secure!==false||!['Lax','Strict'].includes(cookie.sameSite??'')||
    !(cookie.expiry===undefined||Number.isSafeInteger(cookie.expiry)&&cookie.expiry>Math.floor(Date.now()/1000)))throw safeError()
  return {name:cookie.name,value:cookie.value,domain:hostname,path:'/',httpOnly:true,secure:false,sameSite:cookie.sameSite,
    ...(cookie.expiry===undefined?{}:{expiry:cookie.expiry})}
}
function restoreCookie(origin,contract){
  if(contract.reuse!=='suite')return undefined
  const value=suiteCookies.get(cookieKey(origin,contract))
  return value&&checkedCookie(origin,contract,value)
}
function retainCookie(origin,contract,cookie){
  const value=checkedCookie(origin,contract,cookie)
  if(contract.reuse==='suite'){
    const key=cookieKey(origin,contract)
    if(suiteCookies.has(key)||suiteCookies.size>=16)throw safeError()
    suiteCookies.set(key,value)
  }
}
function clearSuite(){suiteCookies.clear()}
function reviewFormScript(username,password,submit,contract,origin){
  const form=username.form
  return window===window.top&&location.origin===origin&&location.pathname===contract.loginPath&&!location.search&&
    username instanceof HTMLInputElement&&password instanceof HTMLInputElement&&
    ['text','email'].includes(username.type)&&password.type==='password'&&username.name===contract.usernameField&&password.name===contract.passwordField&&
    form instanceof HTMLFormElement&&password.form===form&&submit.form===form&&
    (submit instanceof HTMLButtonElement||submit instanceof HTMLInputElement)&&submit.type==='submit'&&
    !username.disabled&&!password.disabled&&!submit.disabled&&!username.readOnly&&!password.readOnly&&
    form.method.toLowerCase()==='post'&&form.enctype==='application/x-www-form-urlencoded'&&
    (!form.target||form.target==='_self')&&!submit.hasAttribute('formaction')&&!submit.hasAttribute('formmethod')&&
    !submit.hasAttribute('formtarget')&&!submit.hasAttribute('formenctype')&&
    new URL(form.action).origin===origin&&new URL(form.action).pathname===contract.submitPath&&!new URL(form.action).search&&!new URL(form.action).hash
}
module.exports={SAFE,targetURL,preflight,credential,childEnv,cancellationCheck,expectedPath,pathOf,createSessionProxy,restoreCookie,retainCookie,checkedCookie,clearSuite,reviewFormScript}
`
