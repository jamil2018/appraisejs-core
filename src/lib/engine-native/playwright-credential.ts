import type { PlaywrightNativeFunction } from './playwright-coverage'
import { playwrightFixtureSource } from './playwright-lifecycle'

export const credentialOperationId = 'browser.forms.fill.configured.credential'
export const credentialFunction: PlaywrightNativeFunction = {
  name: 'fillConfiguredCredential',
  mutates: true,
  body: `const {password,username}=credentialFor(page)
  if(!password)throw Error('Configured environment credential is unavailable.')
  let field
  try {
    if(new URL(page.url()).origin!==new URL(baseURL).origin)throw Error('Credential field outside selected origin.')
    field=await page.locator(input.target).elementHandle({timeout:3000})
    if(!field)throw Error('Credential field unavailable.')
    const kind=await field.evaluate((element,origin)=>{
      if(!(element instanceof HTMLInputElement)||window!==window.top||location.origin!==origin)return
      if(element.type==='password')return 'password'
      if(element.type==='email'||(element.type==='text'&&(element.autocomplete.split(' ').includes('username')||[element.name,element.id].some(name=>/^(?:user[-_]?name|email|login)$/i.test(name)))))return 'username'
    },new URL(baseURL).origin)
    if(!kind||(kind==='username'&&!username)||new URL(page.url()).origin!==new URL(baseURL).origin)
      throw Error('Credential field unavailable.')
    await field.fill(kind==='username'?username:password,{timeout:5000})
    recordCredentialFill(page,stepId,kind)
  } catch {
    // Native browser errors may contain entered values. The protected native
    // reporter independently discards all runtime error text and stdio.
    throw Error('Configured environment credential could not be filled.')
  } finally { if(field) await field.dispose().catch(()=>{}) }`,
}

const credentialPreflightSource = `function managedHttpsCredentialMode(){return process.env.APPRAISE_NATIVE_CREDENTIAL_MODE==='brokered-https-loopback-v1'}
function managedCredentialMode(){return process.env.APPRAISE_NATIVE_CREDENTIAL_MODE==='brokered-http-loopback-v1'||managedHttpsCredentialMode()}
function credentialPreflight() {
  if(process.env.APPRAISE_NATIVE_CREDENTIAL_MODE&&!managedCredentialMode())
    throw Error('Unsupported managed credential mode.')
  if(managedCredentialMode()){
    let target
    try{target=new URL(process.env.APPRAISE_BASE_URL)}catch{throw Error('Managed credential origin is unavailable.')}
    if(process.env.APPRAISE_NATIVE_POLICY!=='1'||process.env.APPRAISE_NATIVE_PERMISSION_MODE!=='per-request-v1'||!process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET||process.env.APPRAISE_ALLOW_CHANGES!=='true'||
      target.protocol!==(managedHttpsCredentialMode()?'https:':'http:')||(managedHttpsCredentialMode()&&process.env.APPRAISE_NATIVE_HTTPS_POLICY!=='owned-loopback-ca-v1')||target.hostname!=='127.0.0.1'||!target.port||target.username||target.password||target.search||target.hash||
      process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_USERNAME||!process.env.APPRAISE_NATIVE_CREDENTIAL_SOCKET||
      !/^[a-f0-9]{64}$/.test(process.env.APPRAISE_NATIVE_CREDENTIAL_TOKEN||'')||!/^[A-Za-z0-9._-]{1,128}$/.test(process.env.APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID||''))
      throw Error('Managed credential broker scope is unavailable.')
  }else{
    if(process.env.APPRAISE_NATIVE_POLICY==='1'||process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET||process.env.APPRAISE_NATIVE_PERMISSION_MODE||process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH)
      throw Error('Configured credentials require an explicit managed credential broker or standalone execution.')
    if(!process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_PASSWORD.length>4096||
      (process.env.APPRAISE_ENV_USERNAME&&process.env.APPRAISE_ENV_USERNAME.length>4096))
      throw Error('Configured environment credential is unavailable.')
  }
  if(process.env.DEBUG||process.env.PWDEBUG||process.env.NODE_DEBUG||process.env.PLAYWRIGHT_DEBUG)
    throw Error('Debug logging is incompatible with credential-protected execution.')
  if(process.env.CHROME_BIN||process.env.PLAYWRIGHT_BROWSERS_PATH)
    throw Error('Credential-protected execution requires the pinned default Playwright browser.')
}`

export const credentialGuardSource = `// appraise-native-managed-credential-broker: v1
// appraise-native-managed-https-credential-broker: v1
${credentialPreflightSource}
const credentialSessions=new WeakMap()
function credentialFor(page){
  if(!managedCredentialMode())return {password:process.env.APPRAISE_ENV_PASSWORD,username:process.env.APPRAISE_ENV_USERNAME}
  const session=credentialSessions.get(page.context())
  if(!session||credentialCancelled())throw Error('Managed credential scope is unavailable.')
  return session.values
}
function credentialCancelled(){
  return !!process.env.APPRAISE_NATIVE_CANCEL_FILE&&require('node:fs').existsSync(process.env.APPRAISE_NATIVE_CANCEL_FILE)
}
function requestManagedCredential(caseId,origin){
  return new Promise((resolve,reject)=>{
    const requestId=require('node:crypto').randomUUID()
    const environmentId=process.env.APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID
    const socket=require('node:net').createConnection({path:process.env.APPRAISE_NATIVE_CREDENTIAL_SOCKET})
    let response='',settled=false
    const timeout=setTimeout(()=>finish(),2000)
    const poll=setInterval(()=>{if(credentialCancelled())finish()},50)
    function finish(value){
      if(settled)return
      settled=true;clearTimeout(timeout);clearInterval(poll);socket.destroy()
      response=''
      if(value&&!credentialCancelled())resolve({requestId,environmentId,values:value})
      else reject(Error('Managed credential broker did not supply its exact authorized runtime credential.'))
    }
    socket.setEncoding('utf8')
    socket.on('connect',()=>socket.write(JSON.stringify({version:1,token:process.env.APPRAISE_NATIVE_CREDENTIAL_TOKEN,requestId,caseId,environmentId,origin})+String.fromCharCode(10)))
    socket.on('data',chunk=>{response+=chunk;if(Buffer.byteLength(response)>32768)finish()})
    socket.on('error',()=>finish())
    socket.on('end',()=>{
      try{
        if(!response.endsWith(String.fromCharCode(10))||response.indexOf(String.fromCharCode(10))!==response.length-1)return finish()
        const result=JSON.parse(response)
        if(!result||![3,4].includes(Object.keys(result).length)||result.version!==1||result.requestId!==requestId||
          typeof result.password!=='string'||result.password.length<8||result.password.length>4096||
          (Object.hasOwn(result,'username')?(typeof result.username!=='string'||result.username.length<3||result.username.length>4096||Object.keys(result).length!==4):Object.keys(result).length!==3))
          return finish()
        if(Object.keys(result).some(key=>!['version','requestId','username','password'].includes(key)))return finish()
        finish({password:result.password,username:result.username})
      }catch{finish()}
    })
    socket.on('close',()=>finish())
  })
}
async function assertCredentialRuntime(info,page,baseURL) {
  credentialPreflight()
  const reporters=info.config.reporter
  const expected=require('node:path').resolve(__dirname,'credential-reporter.cjs')
  if(reporters.length!==1||reporters[0][0]!==expected)
    throw Error('Credential-protected execution requires its value-free reporter.')
  const use=info.project.use
  if(use.trace!=='off'||use.screenshot!=='off'||use.video!=='off'||process.env.PLAYWRIGHT_NO_COPY_PROMPT!=='1')
    throw Error('Trace and media capture are incompatible with credential-protected execution.')
  if(!managedCredentialMode())return
  const ids=info.annotations.filter(a=>a.type==='appraise.caseId')
  if(ids.length!==1||!ids[0].description||credentialSessions.has(page.context())||credentialCancelled())
    throw Error('Managed credential case identity is unavailable.')
  const caseId=ids[0].description
  const session=await requestManagedCredential(caseId,new URL(baseURL).origin)
  // The exact worker's owner-side proxy receives transient detection material;
  // it never forwards that material as metadata or writes it to disk.
  require('./playwright-fixtures.cjs').bindManagedCredentialScope(page,session.values)
  credentialSessions.set(page.context(),{...session,caseId,annotations:info.annotations})
  info.annotations.push({type:'appraise.credentialReceipt',description:JSON.stringify({version:'1',scope:managedHttpsCredentialMode()?'https-loopback-credential-broker-v1':'http-loopback-credential-broker-v1',caseId,environmentId:session.environmentId,requestId:session.requestId})})
}
function recordCredentialFill(page,stepId,field){
  if(!managedCredentialMode())return
  const session=credentialSessions.get(page.context())
  if(!session||credentialCancelled()||typeof stepId!=='string'||!stepId||!['username','password'].includes(field))
    throw Error('Managed credential fill lacks exact executable scope.')
  session.annotations.push({type:'appraise.credentialFill',description:JSON.stringify({caseId:session.caseId,stepId,field})})
}
function clearCredentialRuntime(page){credentialSessions.delete(page.context())}
`

function replaceOnce(source: string, from: string, to: string) {
  if (source.split(from).length !== 2) throw Error('Native browser fixture changed; requalify credentials.')
  return source.replace(from, () => to)
}
// Managed credentials are resolved in the native worker only, not inherited by
// the bridge or Chromium. Standalone env-based runtime values remain separate.
export function credentialFixtureSource(caseCount: number) {
  return [
    ['const managedPolicies = new WeakMap()', 'const managedPolicies = new WeakMap()\n' + credentialPreflightSource],
    [
      "    const policy = process.env.APPRAISE_NATIVE_POLICY === '1'",
      '    credentialPreflight()\n    if(managedCredentialMode() && ' +
        String(caseCount) +
        "!==1)throw Error('Managed credential artifacts require a single exact case.')\n    const policy = process.env.APPRAISE_NATIVE_POLICY === '1'",
    ],
    [
      '          ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),',
      "          env:Object.fromEntries(Object.entries(process.env).filter(([name])=>!['APPRAISE_ENV_PASSWORD','APPRAISE_ENV_USERNAME'].includes(name)&&!['APPRAISE_NATIVE_CREDENTIAL_TOKEN','APPRAISE_NATIVE_CREDENTIAL_SOCKET','APPRAISE_NATIVE_PERMISSION_TOKEN','APPRAISE_NATIVE_PERMISSION_SOCKET','APPRAISE_NATIVE_HTTPS_DIRECTORY','APPRAISE_NATIVE_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE','APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_POLICY','APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK','APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY'].includes(name))),",
    ],
    [
      "          ...(policy?.permission||policy?.httpsMode||policy?.directMode ? {env:Object.fromEntries(Object.entries(process.env).filter(([name])=>!['APPRAISE_NATIVE_PERMISSION_TOKEN','APPRAISE_NATIVE_PERMISSION_SOCKET','APPRAISE_NATIVE_HTTPS_DIRECTORY','APPRAISE_NATIVE_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE','APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_POLICY','APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK','APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY'].includes(name)))} : {}),",
      '',
    ],
  ].reduce((source, [from, to]) => replaceOnce(source, from, to), playwrightFixtureSource)
}

/** A native custom Playwright reporter, not a runner or compile layer.
 * Use the public reporter API and retain exact case/step evidence only.
 * Arbitrary runtime error strings, snippets, stack traces, attachments,
 * stdout/stderr and binary bodies are never serialized or printed.
 */
export const credentialReporterSource = `const { mkdir, writeFile } = require('node:fs/promises')
const safeFailure=()=>({message:'Credential-protected native action or runner error.'})
function annotations(items,completedSteps) {
  const output=[]
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
  const safeId=value=>typeof value==='string'&&value.length>0&&value.length<=1000
  const safeCount=value=>Number.isSafeInteger(value)&&value>=0&&value<=1000000
  for(const a of items){
    if(a.type==='skip'){output.push({type:a.type,description:'Explicit mutation approval required.'});continue}
    if(['appraise.caseId','appraise.assertionFailure','appraise.dialogIntent','appraise.dialogHandled'].includes(a.type)&&safeId(a.description)){output.push({type:a.type,description:a.description});continue}
    if(a.type==='appraise.variableDiagnostic'&&typeof a.description==='string'&&a.description.length<=2500){
      try{const d=JSON.parse(a.description),v=d.diagnostic
        if(Object.keys(d).length===3&&safeId(d.caseId)&&safeId(d.stepId)&&completedSteps.has(d.stepId)&&v&&Object.keys(v).length===2&&((['string','sensitive','download','artifactPath','screenshot','popup'].includes(v.type)&&v.value==='[REDACTED]')||(v.type==='synthetic'&&typeof v.value==='string'&&v.value.length<=1000)))
          output.push({type:a.type,description:JSON.stringify({caseId:d.caseId,stepId:d.stepId,diagnostic:{type:v.type,value:v.value}})})
      }catch{}
      continue
    }
    if(a.type==='appraise.policyDenied'&&a.description==='managed-origin-method'){output.push({type:a.type,description:a.description});continue}
    if(!['appraise.policyReceipt','appraise.credentialReceipt','appraise.credentialFill'].includes(a.type)||typeof a.description!=='string'||a.description.length>16384)continue
    try{
      const value=JSON.parse(a.description)
      let safe
      if(a.type==='appraise.policyReceipt'){
        const httpsScope=value.scope==='https-loopback-origin-method-v1'||value.scope==='https-loopback-per-request-v1'
        const sessionScope=value.scope==='https-direct-session-authorized-read-v1'||value.scope==='https-direct-session-authorized-per-request-v1'
        const directScope=sessionScope||value.scope==='https-direct-authorized-read-v1'||value.scope==='https-direct-authorized-per-request-v1'
        const sessionCounts=['directSessionAcceptedCookies','directSessionCookieRequests','directSessionStrippedCookieResponses','directSessionRejectedCookies']
        const directCounts=['directAuthorizedReadRequests','directAuthorizedMutationRequests','directUpstreamReadAttempts','directUpstreamMutationAttempts','directFulfilledResponses','directDroppedCookieResponses']
        const counts=['continuedReadRequests','continuedMutationRequests','proxiedReadAttempts','proxiedMutationAttempts','deniedRequests','unscopedWireDenials',...((httpsScope||directScope)?['tlsVerifiedRequests','tlsRejectedRequests']:[]),...(directScope?directCounts:[]),...(sessionScope?sessionCounts:[])]
        const permission=value.permissionMode==='per-request-v1'
        const extra=['permissionRequests','permissionApprovals','permissionConsumes','permissionViolations']
        const idKeys=['permissionRequestIds','permissionConsumedIds']
        const keys=['version','scope','caseId','mutationAllowed',...counts,...(httpsScope?['tlsTrustHash']:[]),...(directScope?['directTrustHash','directTrustMode','directResponseBytes']:[]),...(sessionScope?['directSessionPolicy']:[]),...(permission?['permissionMode',...extra,...idKeys]:[])]
        if(value.version!=='1'||value.scope!==(sessionScope?(permission?'https-direct-session-authorized-per-request-v1':'https-direct-session-authorized-read-v1'):directScope?(permission?'https-direct-authorized-per-request-v1':'https-direct-authorized-read-v1'):httpsScope?(permission?'https-loopback-per-request-v1':'https-loopback-origin-method-v1'):(permission?'http-loopback-per-request-v1':'http-loopback-origin-method-v1'))||!safeId(value.caseId)||typeof value.mutationAllowed!=='boolean'||
           Object.keys(value).length!==keys.length||!keys.every(key=>Object.hasOwn(value,key))||!counts.every(key=>safeCount(value[key]))||(httpsScope&&!/^sha256:[a-f0-9]{64}$/.test(value.tlsTrustHash))||(directScope&&(!/^sha256:[a-f0-9]{64}$/.test(value.directTrustHash)||!['custom-public-ca','node-builtin-ca'].includes(value.directTrustMode)||!Number.isSafeInteger(value.directResponseBytes)||value.directResponseBytes<0||value.directResponseBytes>16*1024*1024)))continue
        if(sessionScope&&(value.directSessionPolicy!=='ephemeral-exact-origin-cookie-v1'||value.directSessionAcceptedCookies>1||value.directSessionStrippedCookieResponses>1))continue
        if(permission&&(!extra.every(key=>safeCount(value[key]))||!idKeys.every(key=>Array.isArray(value[key])&&value[key].length<=128&&value[key].every(id=>typeof id==='string'&&uuid.test(id)))))continue
        safe=Object.fromEntries(keys.map(key=>[key,value[key]]))
      }else if(a.type==='appraise.credentialReceipt'){
        if(Object.keys(value).length===5&&value.version==='1'&&['http-loopback-credential-broker-v1','https-loopback-credential-broker-v1'].includes(value.scope)&&safeId(value.caseId)&&/^[A-Za-z0-9._-]{1,128}$/.test(value.environmentId)&&typeof value.requestId==='string'&&uuid.test(value.requestId))
          safe={version:value.version,scope:value.scope,caseId:value.caseId,environmentId:value.environmentId,requestId:value.requestId}
      }else if(Object.keys(value).length===3&&safeId(value.caseId)&&safeId(value.stepId)&&completedSteps.has(value.stepId)&&['username','password'].includes(value.field)){
        safe={caseId:value.caseId,stepId:value.stepId,field:value.field}
      }
      if(safe)output.push({type:a.type,description:JSON.stringify(safe)})
    }catch{/* Unknown or malformed runtime annotations are not copied. */}
  }
  return output
}
function completedSteps(result){return new Set((result?.steps??[]).filter(s=>s.category==='test.step'&&!s.error&&s.duration>=0).map(s=>s.title))}

function steps(items) {
  return items.filter(s=>s.category==='test.step').map(s=>({title:s.title,duration:s.duration,
    ...(s.error?{error:safeFailure()}:{}),
    ...(s.steps.some(child=>child.category==='test.step')?{steps:steps(s.steps)}:{})
  }))
}
class CredentialReporter {
  printsToStdio(){return true}
  onBegin(_config,suite){this.suite=suite;this.failures=[]}
  onStdOut(){}
  onStdErr(){}
  onError(){(this.failures??=[]).push(safeFailure())}
  async onEnd(){
    const tests=this.suite?.allTests()??[]
    const report={
      errors:this.failures??[],
      suites:tests.map(test=>({specs:[{title:test.title,tests:[{
        annotations:annotations(test.annotations,completedSteps(test.results[0])),expectedStatus:test.expectedStatus,status:test.outcome(),
        results:test.results.map(r=>({status:r.status,retry:r.retry,duration:r.duration,
          ...(r.error?{error:safeFailure()}:{}),errors:r.errors.map(safeFailure),
          annotations:annotations(r.annotations,completedSteps(r)),steps:steps(r.steps)
        }))
      }]}]}))
    }
    await mkdir('test-results',{recursive:true,mode:0o700})
    await writeFile('test-results/report.json',JSON.stringify(report,null,2)+'\\n',{mode:0o600})
  }
}
module.exports=CredentialReporter
`

/** Direct authorized responses use the same bounded value-free reporter. */
export const directHttpsReporterSource = credentialReporterSource.replace(
  'Credential-protected native action or runner error.',
  'Managed direct HTTPS native action or runner error.',
)
