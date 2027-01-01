import type { PlaywrightNativeFunction } from './playwright-coverage'
import { playwrightFixtureSource } from './playwright-lifecycle'

export const credentialOperationId = 'browser.forms.fill.configured.credential'
export const credentialFunction: PlaywrightNativeFunction = {
  name: 'fillConfiguredCredential',
  mutates: true,
  body: `const password=process.env.APPRAISE_ENV_PASSWORD
  const username=process.env.APPRAISE_ENV_USERNAME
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
  } catch {
    // Native browser errors may contain entered values. The protected native
    // reporter independently discards all runtime error text and stdio.
    throw Error('Configured environment credential could not be filled.')
  } finally { if(field) await field.dispose().catch(()=>{}) }`,
}

const credentialPreflightSource = `function credentialPreflight() {
  if(process.env.APPRAISE_NATIVE_POLICY==='1'||process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET||process.env.APPRAISE_NATIVE_PERMISSION_MODE)
    throw Error('Configured credentials are only qualified for explicit standalone execution.')
  if(!process.env.APPRAISE_ENV_PASSWORD||process.env.APPRAISE_ENV_PASSWORD.length>4096||
    (process.env.APPRAISE_ENV_USERNAME&&process.env.APPRAISE_ENV_USERNAME.length>4096))
    throw Error('Configured environment credential is unavailable.')
  if(process.env.DEBUG||process.env.PWDEBUG||process.env.NODE_DEBUG||process.env.PLAYWRIGHT_DEBUG)
    throw Error('Debug logging is incompatible with credential-protected execution.')
  if(process.env.CHROME_BIN||process.env.PLAYWRIGHT_BROWSERS_PATH)
    throw Error('Credential-protected execution requires the pinned default Playwright browser.')
}`

export const credentialGuardSource = `${credentialPreflightSource}
function assertCredentialRuntime(info) {
  credentialPreflight()
  const reporters=info.config.reporter
  const expected=require('node:path').resolve(__dirname,'credential-reporter.cjs')
  if(reporters.length!==1||reporters[0][0]!==expected)
    throw Error('Credential-protected execution requires its value-free reporter.')
  const use=info.project.use
  if(use.trace!=='off'||use.screenshot!=='off'||use.video!=='off'||process.env.PLAYWRIGHT_NO_COPY_PROMPT!=='1')
    throw Error('Trace and media capture are incompatible with credential-protected execution.')
}`

function replaceOnce(source: string, from: string, to: string) {
  if (source.split(from).length !== 2) throw Error('Native browser fixture changed; requalify credentials.')
  return source.replace(from, () => to)
}
// Preflight before native Chromium launch. Never place the runtime credential
// variables into the browser child process environment.
export const credentialFixtureSource = [
  ['const managedPolicies = new WeakMap()', 'const managedPolicies = new WeakMap()\n' + credentialPreflightSource],
  [
    "    const policy = process.env.APPRAISE_NATIVE_POLICY === '1'",
    "    credentialPreflight()\n    const policy = process.env.APPRAISE_NATIVE_POLICY === '1'",
  ],
  [
    '          ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),',
    "          env:Object.fromEntries(Object.entries(process.env).filter(([name])=>!['APPRAISE_ENV_PASSWORD','APPRAISE_ENV_USERNAME'].includes(name))),",
  ],
].reduce((source, [from, to]) => replaceOnce(source, from, to), playwrightFixtureSource)

/** A native custom Playwright reporter, not a runner or compile layer.
 * Use the public reporter API and retain exact case/step evidence only.
 * Arbitrary runtime error strings, snippets, stack traces, attachments,
 * stdout/stderr and binary bodies are never serialized or printed.
 */
export const credentialReporterSource = `const { mkdir, writeFile } = require('node:fs/promises')
const safeFailure=()=>({message:'Credential-protected native action or runner error.'})
function annotations(items) {
  return items.filter(a=>['appraise.caseId','appraise.assertionFailure','appraise.dialogIntent','appraise.dialogHandled','skip'].includes(a.type))
    .map(a=>({type:a.type,...(a.type==='skip'?{description:'Explicit mutation approval required.'}:{description:a.description})}))
}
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
        annotations:annotations(test.annotations),expectedStatus:test.expectedStatus,status:test.outcome(),
        results:test.results.map(r=>({status:r.status,retry:r.retry,duration:r.duration,
          ...(r.error?{error:safeFailure()}:{}),errors:r.errors.map(safeFailure),
          annotations:annotations(r.annotations),steps:steps(r.steps)
        }))
      }]}]}))
    }
    await mkdir('test-results',{recursive:true,mode:0o700})
    await writeFile('test-results/report.json',JSON.stringify(report,null,2)+'\\n',{mode:0o600})
  }
}
module.exports=CredentialReporter
`
