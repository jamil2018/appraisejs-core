/** Invocation-only credential client custody, exact selected loopback fixture.
 * Never place secret values in manifests, Action literals, browser children,
 * reporter, terminal errors, or an ambient request context. */
export const nativeApiClientRuntimeSource = String.raw`// appraise-native-api-client-credentials: v1
const manifest=require('./native-api-client-manifest.json')
const path=require('node:path')
const {existsSync}=require('node:fs')
const SAFE='Credential-protected native action or runner error.'
const prefix='APPRAISE_NATIVE_API_CLIENT_'
const refPattern=/^[A-Z][A-Z0-9_]{0,31}$/
const tokenPattern=/^[A-Za-z0-9._~+/-]{8,4096}={0,2}$/
const usernamePattern=/^[A-Za-z0-9._-]{3,128}$/
const passwordPattern=/^[A-Za-z0-9._~+!@#$%&*()+=:/?-]{8,256}$/
const fail=()=>Error(SAFE)
const safeStepSymbol=Symbol('native-api-client-safe-step')
function stepError(stepId){
  const error=Error('Step '+stepId+' failed: '+SAFE);error[safeStepSymbol]=true;return error
}
function terminalError(error){return Error(error?.[safeStepSymbol]===true?error.message:SAFE)}
function targetURL(){
  const target=new URL(process.env.APPRAISE_BASE_URL)
  if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||
    target.username||target.password||target.search||target.hash||target.pathname!=='/')throw fail()
  return target
}
function cancellationCheck(){
  if(process.env.APPRAISE_NATIVE_CANCEL_FILE&&existsSync(process.env.APPRAISE_NATIVE_CANCEL_FILE))throw fail()
}
function preflight(){
  try{
    cancellationCheck()
    const target=targetURL()
    if(process.env.APPRAISE_ALLOW_CHANGES!=='true'||
      process.env.APPRAISE_NATIVE_POLICY||process.env.APPRAISE_NATIVE_CREDENTIAL_MODE||
      process.env.APPRAISE_NATIVE_PERMISSION_MODE||process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY||
      process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_USERNAME||process.env.SELENIUM_REMOTE_URL||
      ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','GLOBAL_AGENT_HTTP_PROXY','NODE_USE_ENV_PROXY'].some(k=>process.env[k])||
      Object.keys(process.env).some(k=>k.startsWith('APPRAISE_NATIVE_SESSION_')||k.startsWith('APPRAISE_NATIVE_IDENTITY_'))||
      ['DEBUG','NODE_DEBUG','SELENIUM_DEBUG','CHROMEDRIVER_VERBOSE','CHROME_LOG_FILE','PWDEBUG','PLAYWRIGHT_DEBUG','NODE_OPTIONS'].some(k=>process.env[k])||
      process.execArgv.some(arg=>/^(?:--inspect|--cpu-prof|--heap-prof|--report|--trace)/.test(arg)))throw fail()
    if(process.env[prefix+'APPROVED_ORIGIN']!==target.origin)throw fail()
    const approved=JSON.parse(process.env[prefix+'APPROVED_REFS']??'[]')
    if(JSON.stringify(approved)!==JSON.stringify(manifest.identityRefs))throw fail()
    const known=new Set([prefix+'APPROVED_REFS',prefix+'APPROVED_ORIGIN'])
    for(const {ref,kind} of approved){
      if(!refPattern.test(ref)||!['bearer','basic'].includes(kind))throw fail()
      if(kind==='bearer'){
        const key=prefix+ref+'_TOKEN';known.add(key)
        if(!tokenPattern.test(process.env[key]??''))throw fail()
      }else{
        const u=prefix+ref+'_USERNAME',p=prefix+ref+'_PASSWORD';known.add(u);known.add(p)
        if(!usernamePattern.test(process.env[u]??'')||!passwordPattern.test(process.env[p]??''))throw fail()
      }
    }
    if(Object.keys(process.env).some(key=>key.startsWith(prefix)&&!known.has(key)))throw fail()
  }catch{throw fail()}
}
function configureCase(state,caseId){
  preflight()
  const c=manifest.cases.find(c=>c.caseId===caseId)
  if(!c||state.apiClientResources)throw fail()
  state.apiClientResources=new Map(c.apiClients.map(client=>[client.name,client]))
}
function credentials(client){
  const {ref,kind}=client.identity
  if(kind==='bearer'){
    const token=process.env[prefix+ref+'_TOKEN']
    if(!tokenPattern.test(token??''))throw fail()
    return {authorization:'Bearer '+token,privateValues:[token,'Bearer '+token]}
  }
  if(kind==='basic'){
    const username=process.env[prefix+ref+'_USERNAME'],password=process.env[prefix+ref+'_PASSWORD']
    if(!usernamePattern.test(username??'')||!passwordPattern.test(password??''))throw fail()
    const wire=Buffer.from(username+':'+password,'utf8').toString('base64')
    return {authorization:'Basic '+wire,privateValues:[username,password,wire,'Basic '+wire]}
  }
  throw fail()
}
function authorization(state,input,method,target){
  preflight()
  const client=state.apiClientResources?.get(input.clientRef)
  if(!client||!client.requests.some(r=>r.method===method&&r.path===target.pathname&&r.queryJson===input.queryJson))throw fail()
  if(target.origin!==targetURL().origin)throw fail()
  return credentials(client)
}
function ensureResponseDoesNotEcho(auth,headers,bytes){
  if(!auth)return
  const values=auth.privateValues.flatMap(value=>[value,encodeURIComponent(value)])
  for(const value of values)if(bytes.includes(Buffer.from(value,'utf8'))||
    Object.values(headers).some(header=>typeof header==='string'&&header.includes(value)||Array.isArray(header)&&header.some(item=>String(item).includes(value))))throw fail()
}
function childEnvironment(){
  return Object.fromEntries(['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL','SystemRoot','SYSTEMROOT','WINDIR','USERPROFILE','LOCALAPPDATA','APPDATA'].flatMap(name=>process.env[name]===undefined?[]:[[name,process.env[name]]]))
}
function assertPlaywrightReporter(info){
  preflight()
  const expected=path.resolve(__dirname,'credential-reporter.cjs')
  if(info.config.reporter.length!==1||info.config.reporter[0][0]!==expected||
    info.project.use.trace!=='off'||info.project.use.screenshot!=='off'||info.project.use.video!=='off'||
    process.env.PLAYWRIGHT_NO_COPY_PROMPT!=='1')throw fail()
}
function assertSeleniumRuntime(){
  preflight()
  if(!process.env.CHROME_BIN||!process.env.CHROMEDRIVER_PATH)throw fail()
  require('selenium-webdriver').logging.getLogger('').setLevel(require('selenium-webdriver').logging.Level.OFF)
}
module.exports={SAFE,preflight,configureCase,authorization,ensureResponseDoesNotEcho,childEnvironment,stepError,terminalError,assertPlaywrightReporter,assertSeleniumRuntime}
`

/** Fail closed if the base fixture changes before requalification. */
export function apiClientPlaywrightFixture(source: string) {
  const anchors: [string, string][] = [
    [
      'const managedPolicies = new WeakMap()',
      "const managedPolicies = new WeakMap()\nconst apiClientCustody=require('./native-api-client-runtime.cjs')",
    ],
    [
      '        const browser = await playwright.chromium.launch({',
      '        const browser = await playwright.chromium.launch({\n          env:apiClientCustody.childEnvironment(),',
    ],
  ]
  return anchors.reduce((current, [from, to]) => {
    if (current.split(from).length !== 2)
      throw Error('Native API client fixture changed; requalify credential child isolation.')
    return current.replace(from, () => to)
  }, source)
}
