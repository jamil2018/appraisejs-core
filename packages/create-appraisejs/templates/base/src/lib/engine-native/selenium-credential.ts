import { z } from 'zod'
import { seleniumStockSelector } from './selenium-selector'
import { seleniumNativeReporter } from './selenium-result'

export const seleniumCredentialOperationId = 'browser.forms.fill.configured.credential'
export const seleniumCredentialOperations = [
  [
    seleniumCredentialOperationId,
    z.object({ target: seleniumStockSelector }).strict(),
    'fillConfiguredCredential',
    true,
  ],
] as const

const permitted = new Set([
  'browser.navigation.navigate.to.environment.base.url',
  'browser.navigation.goto',
  seleniumCredentialOperationId,
  'browser.assertions.text',
  'browser.assertions.text-contains',
  'browser.text.assertion.assert.element.equals.text',
  'browser.assertions.value',
  'browser.assertions.visible',
  'browser.wait.wait.for.element',
  'browser.synchronization.wait.for.element.text',
  'browser.waits.timeout',
  'browser.waits.duration',
])

export function isSeleniumCredentialPlan(
  steps: Array<{ operationId: string; reviewedExtension?: boolean; locatorMode?: string }>,
  authSubmission = false,
) {
  const credentials = steps.flatMap((step, index) =>
    step.operationId === seleniumCredentialOperationId ? [index] : [],
  )
  const clicks = steps.flatMap((step, index) => (step.operationId === 'browser.mouse.click' ? [index] : []))
  return (
    steps.length >= 2 &&
    ['browser.navigation.goto', 'browser.navigation.navigate.to.environment.base.url'].includes(steps[0].operationId) &&
    credentials.length > 0 &&
    (!authSubmission
      ? clicks.length === 0
      : clicks.length === 1 && credentials.length === 2 && credentials.every(index => index < clicks[0])) &&
    steps.every(
      (step, index) =>
        !step.reviewedExtension &&
        step.locatorMode !== 'journey' &&
        (permitted.has(step.operationId) || (authSubmission && step.operationId === 'browser.mouse.click')) &&
        (index === 0 ||
          !['browser.navigation.goto', 'browser.navigation.navigate.to.environment.base.url'].includes(
            step.operationId,
          )),
    )
  )
}
export const seleniumCredentialSubmissionPath = z
  .string()
  .regex(/^[/][A-Za-z0-9._/-]{1,160}$/)
  .refine(value => !value.includes('//') && value.split('/').every(segment => segment !== '.' && segment !== '..'))

export const seleniumCredentialSource = `
// appraise-native-credential-custody: v1
const credentialSafeMessage='Credential-protected native action or runner error.'
const credentialNet=require('node:net')
const credentialFs=require('node:fs')
const credentialPath=require('node:path')
const {randomUUID:credentialUUID,createHash:credentialHash}=require('node:crypto')
const credentialStepErrorSymbol=Symbol('credential-safe-native-step')
function credentialStepError(stepId,cancelled){
  const message=cancelled?'Credential-protected native execution cancelled.':credentialSafeMessage
  const error=new Error('Step '+stepId+' failed: '+message)
  error[credentialStepErrorSymbol]=true
  return error
}
function safeCredentialTerminal(error){
  return new Error(error?.[credentialStepErrorSymbol]===true?error.message:credentialSafeMessage)
}
function credentialSafeValue(value){
  return typeof value==='string'&&value.length>0&&value.length<=4096&&
    ![...value].some(ch=>{const n=ch.codePointAt(0);return n<32||n===127||n>=0xe000&&n<=0xf8ff||n>0xffff})
}
function credentialPreflight(authSubmission){
  const mode=process.env.APPRAISE_NATIVE_CREDENTIAL_MODE,httpsMode=mode==='brokered-https-loopback-v1',managed=mode==='brokered-http-loopback-v1'||httpsMode
  const selected=new URL(process.env.APPRAISE_BASE_URL)
  const httpsRuntime=process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH
  if(httpsMode?(selected.protocol!=='https:'||process.env.APPRAISE_NATIVE_HTTPS_POLICY!=='owned-loopback-ca-v1'||!process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||!/^sha256:[a-f0-9]{64}$/.test(process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH??'')):(selected.protocol!=='http:'||httpsRuntime))throw Error(credentialSafeMessage)
  if(process.env.APPRAISE_NATIVE_POLICY!=='1'||!['isolated-dom-v1','brokered-http-loopback-v1','brokered-https-loopback-v1'].includes(mode)||
    (authSubmission?(!managed||process.env.APPRAISE_NATIVE_PERMISSION_MODE!=='per-request-v1'):!!process.env.APPRAISE_NATIVE_PERMISSION_MODE)||process.env.APPRAISE_NATIVE_ALLOW_MUTATIONS==='true'||
    process.env.SELENIUM_REMOTE_URL||!process.env.CHROME_BIN||!process.env.CHROMEDRIVER_PATH||
    ['NODE_OPTIONS','DEBUG','NODE_DEBUG','SELENIUM_DEBUG','CHROMEDRIVER_VERBOSE','CHROME_LOG_FILE'].some(name=>process.env[name])||
    process.execArgv.some(arg=>/^(?:--inspect(?:-brk)?|--cpu-prof|--heap-prof|--report-on-fatalerror|--report-uncaught-exception|--report-on-signal|--trace-events-enabled)(?:=|$)/.test(arg)))
    throw Error(credentialSafeMessage)
  const {logging}=require('selenium-webdriver')
  logging.getLogger('').setLevel(logging.Level.OFF)
  if(managed){
    const socket=process.env.APPRAISE_NATIVE_CREDENTIAL_SOCKET, token=process.env.APPRAISE_NATIVE_CREDENTIAL_TOKEN,environmentId=process.env.APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID
    if(!process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET||typeof socket!=='string'||!credentialPath.isAbsolute(socket)||socket.length>107||[...socket].some(c=>c.charCodeAt(0)<32)||
      !/^[a-f0-9]{64}$/.test(token??'')||!/^[A-Za-z0-9._-]{1,128}$/.test(environmentId??'')||
      process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_USERNAME)throw Error(credentialSafeMessage)
    try{if(!credentialFs.lstatSync(socket).isSocket())throw Error()}catch{throw Error(credentialSafeMessage)}
  }else if(process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET||process.env.APPRAISE_NATIVE_CREDENTIAL_SOCKET||process.env.APPRAISE_NATIVE_CREDENTIAL_TOKEN||
    process.env.APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID||!credentialSafeValue(process.env.APPRAISE_ENV_PASSWORD)||
    (process.env.APPRAISE_ENV_USERNAME!==undefined&&!credentialSafeValue(process.env.APPRAISE_ENV_USERNAME)))
    throw Error(credentialSafeMessage)
}
async function obtainCredential(context){
  if(context.credentialValues)return context.credentialValues
  if(context.credentialLookupStarted)throw Error(credentialSafeMessage)
  context.credentialLookupStarted=true
  if(process.env.APPRAISE_NATIVE_CREDENTIAL_MODE==='isolated-dom-v1'){
    context.credentialValues={password:process.env.APPRAISE_ENV_PASSWORD,username:process.env.APPRAISE_ENV_USERNAME}
    context.policy.credentialLoaded(null)
    return context.credentialValues
  }
  const requestId=credentialUUID(),signal=context.signal
  const values=await new Promise((resolve,reject)=>{
    let finished=false,received=''
    const socket=credentialNet.createConnection({path:process.env.APPRAISE_NATIVE_CREDENTIAL_SOCKET})
    const done=(value)=>{
      if(finished)return;finished=true;clearTimeout(timer)
      signal.removeEventListener('abort',abort);socket.destroy();received=''
      if(value)resolve(value);else reject(Error(credentialSafeMessage))
    }
    const abort=()=>done(null)
    const timer=setTimeout(()=>done(null),2000)
    if(signal.aborted)return done(null)
    signal.addEventListener('abort',abort,{once:true})
    socket.setEncoding('utf8')
    socket.on('connect',()=>socket.write(JSON.stringify({version:1,token:process.env.APPRAISE_NATIVE_CREDENTIAL_TOKEN,requestId,caseId:context.artifacts.caseId,environmentId:process.env.APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID,origin:new URL(context.baseURL).origin})+'\\n'))
    socket.on('data',chunk=>{received+=chunk;if(Buffer.byteLength(received)>32768)done(null)})
    socket.on('error',()=>done(null))
    socket.on('end',()=>{
      try{
        if(!received.endsWith('\\n')||received.slice(0,-1).includes('\\n'))return done(null)
        const reply=JSON.parse(received)
        const keys=Object.keys(reply).sort().join(',')
        if(!['password,requestId,version','password,requestId,username,version'].includes(keys)||
          reply.version!==1||reply.requestId!==requestId||!credentialSafeValue(reply.password)||
          (reply.username!==undefined&&!credentialSafeValue(reply.username)))return done(null)
        done({password:reply.password,username:reply.username})
      }catch{done(null)}
    })
    socket.on('close',()=>done(null))
  })
  signal.throwIfAborted()
  let authHashes
  if(context.policy.credentialAuthSubmission){
    if(!credentialSafeValue(values.username))throw Error(credentialSafeMessage)
    authHashes=[JSON.stringify({username:values.username,password:values.password}),JSON.stringify({password:values.password,username:values.username})].map(body=>credentialHash('sha256').update(body).digest('hex'))
  }
  context.policy.credentialLoaded(requestId,authHashes)
  context.credentialValues=values
  return values
}
function credentialChildEnvironment(){
  return Object.fromEntries(['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL'].flatMap(name=>process.env[name]===undefined?[]:[[name,process.env[name]]]))
}
async function fillConfiguredCredential(context,{target}){
  const {driver,baseURL,policy,signal}=context
  try{
    signal.throwIfAborted()
    const selected=new URL(baseURL).origin
    if(new URL(await driver.getCurrentUrl()).origin!==selected)throw Error()
    const element=await one(driver,target)
    const kind=await driver.executeScript((el,origin)=>{
      if(!(el instanceof HTMLInputElement)||window!==window.top||location.origin!==origin||el.readOnly||el.disabled)return null
      if(el.type==='password')return 'password'
      if(el.type==='email'||(el.type==='text'&&(el.autocomplete.split(' ').includes('username')||[el.name,el.id].some(name=>/^(?:user[-_]?name|email|login)$/i.test(name)))))return 'username'
      return null
    },element,selected)
    if(!kind||!await element.isDisplayed()||!await element.isEnabled())throw Error()
    await policy.startCredentialShield()
    const values=await obtainCredential(context)
    const value=kind==='password'?values.password:values.username
    if(!credentialSafeValue(value))throw Error()
    signal.throwIfAborted()
    // Recheck the same native element after policy activation. No user-supplied
    // secret is ever interpolated into script, locator, path, or source.
    if(new URL(await driver.getCurrentUrl()).origin!==selected||
      !await driver.executeScript((el,origin)=>window===window.top&&location.origin===origin&&el.isConnected&&!el.disabled&&!el.readOnly,element,selected))
      throw Error()
    await element.clear()
    await element.sendKeys(value)
    signal.throwIfAborted()
    await policy.check()
    policy.credentialFilled(kind)
  }catch{throw Error(credentialSafeMessage)}
}
Object.assign(module.exports,{credentialPreflight,credentialChildEnvironment,credentialStepError,safeCredentialTerminal,credentialSafeMessage,fillConfiguredCredential})
`

/** Native node:test reporter redacts at the independent reporter boundary too. */
export const seleniumCredentialReporter = seleniumNativeReporter
  .replace(
    "const bounded = value => String(value ?? '').slice(0, 4000)",
    "const bounded = value => String(value ?? '').slice(0,4000)\n  const safe='Credential-protected native action or runner error.'\n  const cancelled='Credential-protected native execution cancelled.'\n  const protectedTerminals=new WeakMap()",
  )
  .replace(
    "row(data.file).steps.push(JSON.parse(data.message.slice('APPRAISE_SELENIUM_STEP '.length)))",
    `const step=JSON.parse(data.message.slice('APPRAISE_SELENIUM_STEP '.length))
        if(step.error!==undefined)step.error=step.error===cancelled?cancelled:safe
        row(data.file).steps.push(step)`,
  )
  .replace(
    "if (type === 'test:fail') entry.error = bounded(data.details?.error?.cause?.message || data.details?.error?.message)",
    `if (type === 'test:fail') {
        const raw=bounded(data.details?.error?.cause?.message || data.details?.error?.message)
        entry.error=safe
        for(const message of [safe,cancelled]){
          const suffix=' failed: '+message
          if(raw.startsWith('Step ')&&raw.endsWith(suffix)){
            const stepId=raw.slice(5,-suffix.length)
            if(/^[A-Za-z0-9._:-]{1,200}$/.test(stepId))protectedTerminals.set(entry,{stepId,message})
          }
        }
      }`,
  )

  .replace(
    '  yield JSON.stringify({version: 1, engine:',
    `  for(const entry of byFile.values()){
    const terminal=protectedTerminals.get(entry),last=entry.steps.at(-1)
    if(terminal&&last&&last.status!=='passed'&&last.stepId===terminal.stepId&&last.error===terminal.message)
      entry.error='Step '+last.stepId+' failed: '+terminal.message
  }
  yield JSON.stringify({version: 1, engine:`,
  )
