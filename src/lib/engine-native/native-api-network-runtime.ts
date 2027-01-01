// Static reviewed function bodies, embedded during artifact preparation. No
// registry/remote compiler/code generation exists in the generated runner.
export const nativeApiNetworkRuntime = String.raw`
const apiNativeAssert=require('node:assert/strict')
const {setTimeout:apiDelay}=require('node:timers/promises')
const apiResponseLimit=1024*1024
const apiNameDenied=/pass(?:word|code)?|secret|token|credential|authorization|api[_-]?key|session[_-]?id|(?:^|[^a-z])(?:otp|pin)(?:$|[^a-z])/i
const apiSecretPattern=/-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk_live_|sk-proj-|xox[baprs]-|AKIA)[A-Za-z0-9_-]{12,}|\bBearer\s+[\w.=-]{12,}/i
function assertApiNetworkRuntimeScope(){
  if(typeof apiClientResourceModule==='undefined'&&Object.keys(process.env).some(key=>key.startsWith('APPRAISE_NATIVE_API_CLIENT_')))throw Error('Unexpected private API client credentials.')
  if(process.env.APPRAISE_NATIVE_POLICY==='1'||process.env.APPRAISE_NATIVE_PERMISSION_MODE||
    process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_POLICY||
    process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_USERNAME)
    throw Error('Advanced native API and browser mocks require an anonymous independent reviewed target.')
}
function apiTarget(baseURL,path,queryJson){
  assertApiNetworkRuntimeScope()
  const base=new URL(baseURL)
  if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash||
    typeof path!=='string'||!/^\/(?!\/)[A-Za-z0-9._~/-]*$/.test(path)||path.includes('//')||
    path.split('/').some(part=>part==='.'||part==='..'))throw Error('Invalid reviewed API target.')
  const url=new URL(path,base)
  if(url.origin!==base.origin)throw Error('The API target is outside the selected environment.')
  for(const [key,value] of Object.entries(JSON.parse(queryJson)))url.searchParams.append(key,String(value))
  return url
}
function assertApiWrite(method){
  if(!['GET','HEAD'].includes(method)&&process.env.APPRAISE_ALLOW_CHANGES!=='true')
    throw Error('The reviewed API mutation requires explicit execution approval.')
}
function apiEnsureNewVariable(state,name){
  if(state.variables.has(name)||state.variables.size>=256)throw Error('Native API value reference is already used or exceeds the case bound.')
}
function rememberApiResponse(state,name,status,contentType,headerEntries,bytes){
  apiEnsureNewVariable(state,name)
  if(!Number.isInteger(status)||status<100||status>599||bytes.length>apiResponseLimit)
    throw Error('Native API response exceeds the reviewed bounds.')
  const headers=Object.create(null)
  for(const [key,value] of headerEntries)
    if(/^(?:content-type|cache-control|etag|x-test-[a-z0-9-]{1,40})$/.test(key)&&typeof value==='string'&&value.length<=512&&!apiSecretPattern.test(value)&&!apiNameDenied.test(key))
      headers[key]=value
  let json
  if(/^application\/(?:json|[a-z0-9.+-]+\+json)(?:;|$)/i.test(contentType)&&bytes.length){
    try{json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{}
  }
  state.variables.set(name,{type:'apiResponse',value:{status,headers,json},sensitivity:'observed'})
}
function apiReadResponse(state,name){
  const ref=state.variables.get(name)
  if(!ref||ref.type!=='apiResponse')throw Error('A reviewed typed API response is unavailable.')
  return ref.value
}
function apiPointer(value,pointer){
  if(value===undefined)return {found:false}
  if(pointer==='')return {found:true,value}
  for(const part of pointer.split('/').slice(1)){
    const key=part.replace(/~1/g,'/').replace(/~0/g,'~')
    if(apiNameDenied.test(key)||['__proto__','prototype','constructor'].includes(key))throw Error('A protected response field cannot be selected.')
    if(value===null||typeof value!=='object'||!Object.hasOwn(value,key)||
      Array.isArray(value)&&!/^0$|^[1-9][0-9]*$/.test(key))return {found:false}
    value=value[key]
  }
  return {found:true,value}
}
function apiSame(a,b){
  if(a===b)return true
  if(a===null||b===null||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const ak=Object.keys(a),bk=Object.keys(b)
  return ak.length===bk.length&&ak.every(k=>Object.hasOwn(b,k)&&apiSame(a[k],b[k]))
}
function apiScalar(value,type){
  if(type==='string')return typeof value==='string'&&value.length<=4096&&!apiSecretPattern.test(value)
  if(type==='number')return typeof value==='number'&&Number.isFinite(value)
  if(type==='boolean')return typeof value==='boolean'
  if(type==='string[]')return Array.isArray(value)&&value.length<=128&&value.every(v=>apiScalar(v,'string'))
  return false
}
function apiAssertResponseStatus(state,input){
  apiNativeAssert.ok(apiReadResponse(state,input.responseName).status===input.expected,'Native API status mismatch.')
}
function apiAssertResponseJsonEquals(state,input){
  const got=apiPointer(apiReadResponse(state,input.responseName).json,input.pointer)
  apiNativeAssert.ok(got.found&&apiSame(got.value,JSON.parse(input.expectedJson)),'Native API JSON mismatch.')
}
function apiAssertResponseJsonExists(state,input){
  const result=apiReadResponse(state,input.responseName)
  if(result.json===undefined)throw Error('A parsed JSON response body is unavailable.')
  apiNativeAssert.ok(apiPointer(result.json,input.pointer).found===input.expected,'Native API JSON field existence mismatch.')
}
function apiAssertResponseHeader(state,input){
  apiNativeAssert.ok(apiReadResponse(state,input.responseName).headers[input.header]===input.expected,'Native API header mismatch.')
}
function apiExtractResponseJson(state,input){
  apiEnsureNewVariable(state,input.outputName)
  const result=apiPointer(apiReadResponse(state,input.responseName).json,input.pointer)
  if(!result.found||!apiScalar(result.value,input.outputType))throw Error('Reviewed JSON field is absent or has an unsupported type.')
  state.variables.set(input.outputName,{type:input.outputType,value:result.value,sensitivity:'observed'})
}
function apiMockRegistry(state){
  state.apiMocks??=new Map()
  return state.apiMocks
}
function apiNewMock(state,input,url){
  assertApiNetworkRuntimeScope()
  if(process.env.APPRAISE_ALLOW_CHANGES!=='true')throw Error('A reviewed browser mock requires explicit execution approval.')
  const registry=apiMockRegistry(state)
  if(registry.has(input.mockName)||registry.size>=16||[...registry.values()].some(m=>m.url===url.href))
    throw Error('Native browser mock reference or URL already registered, or exceeds case bound.')
  const mock={url:url.href,method:input.method,hits:0,expected:input.hits,pending:new Set(),error:false,closing:false,stop:null,delayController:new AbortController()}
  registry.set(input.mockName,mock)
  return mock
}
async function apiWaitMockDelay(mock,delayMs,signal){
  if(!Number.isInteger(delayMs)||delayMs<0||delayMs>2000)throw Error('Invalid reviewed mock delay.')
  const active=signal?AbortSignal.any([mock.delayController.signal,signal]):mock.delayController.signal
  active.throwIfAborted()
  if(delayMs)await apiDelay(delayMs,undefined,{signal:active})
  if(mock.closing)throw Error('Reviewed mock has closed.')
}
function apiGetMock(state,input){
  const mock=apiMockRegistry(state).get(input.mockName)
  if(!mock||!mock.stop||mock.closing)throw Error('A reviewed browser mock is unavailable.')
  return mock
}
async function apiDrainMock(mock){
  const deadline=Date.now()+5000
  do {
    if(Date.now()>=deadline)throw Error('Native browser mock pending decision timed out.')
    if(mock.pending.size){
      let timer
      try{await Promise.race([Promise.allSettled([...mock.pending]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Native browser mock pending decision timed out.')),Math.max(1,deadline-Date.now()))})])}
      finally{clearTimeout(timer)}
    }
    if(mock.error)throw Error('Native browser mock request decision failed.')
  }while(mock.pending.size)
}
async function apiAssertMockHits(state,input){
  const mock=apiGetMock(state,input)
  await apiDrainMock(mock)
  apiNativeAssert.ok(mock.hits===mock.expected,'Native browser mock hit count mismatch.')
}
async function apiRemoveMock(state,input){
  const mock=apiGetMock(state,input)
  await apiDrainMock(mock)
  apiNativeAssert.ok(mock.hits===mock.expected,'Native browser mock hit count mismatch.')
  mock.closing=true
  await mock.stop()
  await apiDrainMock(mock)
  apiMockRegistry(state).delete(input.mockName)
}
async function finishNativeApiNetwork(state, failed=false){
  if(!state?.apiMocks)return
  const outstanding=[...state.apiMocks.values()]
  let hadError=false
  for(const mock of outstanding){
    mock.closing=true
    mock.delayController.abort()
    // Fail/abort pending intercepted requests before unarming the intercept.
    // This prevents a delayed synthetic decision from leaking onto the wire.
    try{await apiDrainMock(mock)}catch{hadError=true}
    try{if(mock.stop)await mock.stop();await apiDrainMock(mock)}catch{hadError=true}
  }
  state.apiMocks.clear()
  if(!failed&&(hadError||outstanding.length))throw Error('A reviewed native browser mock was not explicitly removed.')
}
`
