import { z } from 'zod'
import { seleniumStockSelector } from './selenium-selector'

const variableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,100}$/)
const variable = z.object({ variableName }).strict()
const expectedFilename = z.object({ variableName, expected: z.string().max(128) }).strict()
const dualDownload = z
  .object({ elementName: seleniumStockSelector, filenameVariable: variableName, pathVariable: variableName })
  .strict()
  .refine(v => v.filenameVariable !== v.pathVariable, 'Distinct filename and path variables required')
const elementVariable = z.object({ elementName: seleniumStockSelector, variableName }).strict()
export const isPortableNativeBasename = (name: string) =>
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) &&
  !name.endsWith('.') &&
  !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(name)
export const seleniumFixtureReference = z.string().refine(value => {
  const match = /^fixture:([^:]+):(sha256:[a-f0-9]{64})$/.exec(value)
  return !!match && isPortableNativeBasename(match[1])
})
export const seleniumFixtureSchema = z
  .object({
    name: z.string().refine(isPortableNativeBasename),
    sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    base64: z.string().max(Math.ceil((1024 * 1024) / 3) * 4),
  })
  .strict()
const destination = z
  .string()
  .refine(value => value.startsWith('artifact:') && isPortableNativeBasename(value.slice(9)))
export const seleniumFixtureUploadId = 'browser.forms.upload.file'
export const seleniumSaveDownloadId = 'browser.downloads.save.download.to.path'

export const seleniumArtifactOperations = [
  ['browser.data.diagnostics.capture.page.screenshot', variable, 'capturePageScreenshot', false],
  ['browser.pointer.capture.element.screenshot', elementVariable, 'captureElementScreenshot', false],
  ['browser.downloads.click.and.store.download', elementVariable, 'clickAndStoreDownload', true],
  ['browser.downloads.click.and.wait.for.download', dualDownload, 'clickAndWaitForDownload', true],
  ['browser.downloads.wait.for.download.event', variable, 'waitAndStoreDownload', false],
  ['browser.download.assertion.assert.downloaded.filename', expectedFilename, 'assertDownloadedFilename', false],
  [
    'browser.download.assertion.assert.stored.download.filename',
    expectedFilename,
    'assertStoredDownloadFilename',
    false,
  ],
  ['browser.download.assertion.assert.download.path.available', variable, 'assertOwnedDownloadPath', false],
  ['browser.forms.upload.stored.file', elementVariable, 'uploadOwnedDownload', true],
  [
    seleniumFixtureUploadId,
    z.object({ filePath: seleniumFixtureReference, elementName: seleniumStockSelector }).strict(),
    'uploadReviewedFixture',
    true,
  ],
  [
    seleniumSaveDownloadId,
    z.object({ downloadVariable: variableName, targetPath: destination }).strict(),
    'saveReviewedDownload',
    false,
  ],
] as const
export const seleniumDownloadOperationIds = new Set<string>(seleniumArtifactOperations.slice(2, 5).map(op => op[0]))
export const seleniumArtifactOperationIds = new Set<string>(seleniumArtifactOperations.map(op => op[0]))

export const seleniumArtifactSource = `
// appraise-native-artifact-custody: v1
// Private runtime output, never source code or arbitrary reviewed local paths.
const { randomUUID: artifactUUID, createHash: artifactHash } = require('node:crypto')
const { mkdtemp: artifactDir, mkdir: artifactMkdir, writeFile: artifactWrite, rm: artifactRemove, lstat: artifactStat, readdir: artifactList, open: artifactOpen }=require('node:fs/promises')
const {constants:artifactFsFlags}=require('node:fs')
const artifactPath=require('node:path')
const MAX_ARTIFACT_BYTES=16*1024*1024
const MAX_CASE_BYTES=32*1024*1024
const MAX_CASE_FILES=16
function portableArtifactName(name){
  return typeof name==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)&&!name.endsWith('.')&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(name)
}
async function assertSelectedTopLevel(context,operation){
  const {driver,baseURL}=context
  const actual=await driver.executeScript(()=>({origin:location.origin,topLevel:window===window.top}))
  if(!actual.topLevel||actual.origin!==new URL(baseURL).origin||new URL(await driver.getCurrentUrl()).origin!==actual.origin)
    throw Error(operation+' requires the selected top-level environment')
}
function assertScreenshotPixels(pixels){
  if(!Number.isFinite(pixels)||pixels<=0||pixels>16*1024*1024)throw Error('Native screenshot pixel limit exceeded')
}
async function saveArtifact(context,name,filename,bytes,type){
  if(name!==null&&context.variables.get(name)?.type==='sensitive')throw Error('Sensitive runtime value cannot be overwritten')
  const state=context.artifacts,active=state?.activeStep
  if(!active||context.signal.aborted)throw Error('Native artifact staging requires an active uncancelled Action')
  if(!portableArtifactName(filename))throw Error('Invalid native artifact basename')
  if(!Buffer.isBuffer(bytes)||bytes.length>MAX_ARTIFACT_BYTES||state.bytes+bytes.length>MAX_CASE_BYTES||state.items.size>=MAX_CASE_FILES)throw Error('Native artifact byte or file limit exceeded')
  state.root??=await artifactDir(artifactPath.join(process.cwd(),'native-artifacts-'))
  const id=artifactUUID(),folder=artifactPath.join(state.root,id),file=artifactPath.join(folder,filename)
  await artifactMkdir(folder,{mode:0o700})
  try{
    await artifactWrite(file,bytes,{flag:'wx',mode:0o600})
    if(state.activeStep!==active||context.signal.aborted)throw Error('Native artifact Action is no longer active')
    const item={id,filename,bytes:bytes.length,sha256:artifactHash('sha256').update(bytes).digest('hex'),file,type,stepId:active.stepId,committed:false}
    state.items.set(id,item);state.bytes+=bytes.length
    if(name!==null)context.variables.set(name,{type,id})
    return item
  }catch(error){await artifactRemove(folder,{recursive:true,force:true});throw Error('Native artifact staging failed',{cause:error})}
}
function beginArtifactStep(context,stepId){
  if(context.artifacts.activeStep||context.signal.aborted)throw Error('Native artifact Action overlap or cancellation')
  context.artifacts.activeStep={stepId}
}
function endArtifactStep(context){context.artifacts.activeStep=null}
async function verifyArtifactStep(context,stepId){
  const state=context.artifacts
  if(state.activeStep?.stepId!==stepId||context.signal.aborted)throw Error('Native artifact receipt Action is not active')
  const entries=[...state.items.values()].filter(item=>item.stepId===stepId&&!item.committed)
  if(!entries.length)return []
  if(typeof artifactFsFlags.O_NOFOLLOW!=='number')throw Error('Native artifact no-follow verification unavailable')
  const receipts=[]
  for(const item of entries){
    const relativePath=artifactPath.relative(process.cwd(),item.file).split(artifactPath.sep).join('/')
    const expectedPath=artifactPath.basename(state.root)+'/'+item.id+'/'+item.filename
    if(relativePath!==expectedPath||!/^native-artifacts-[A-Za-z0-9]{6}$/.test(artifactPath.basename(state.root)))
      throw Error('Native artifact receipt path is outside owned output')
    const bytes=await readOwnedDownload(item.file,MAX_ARTIFACT_BYTES)
    const sha256=artifactHash('sha256').update(bytes).digest('hex')
    if(bytes.length!==item.bytes||sha256!==item.sha256||context.signal.aborted||state.activeStep?.stepId!==stepId)
      throw Error('Native staged artifact bytes changed or Action cancelled')
    receipts.push({caseId:state.caseId,stepId,artifactId:item.id,kind:item.type==='screenshot'?'screenshot':'download',relativePath,fileName:item.filename,size:bytes.length,sha256:'sha256:'+sha256})
  }
  for(const item of entries)item.committed=true
  return receipts
}
async function writeArtifactManifest(context){
  const state=context.artifacts
  if(!state?.root)return
  const items=[...state.items.values()].filter(item=>item.committed).map(({id,filename,bytes,sha256,type})=>({id,filename,bytes,sha256,type}))
  await artifactWrite(artifactPath.join(state.root,'manifest.json'),JSON.stringify({version:1,caseId:state.caseId,items})+'\\n',{flag:'wx',mode:0o600})
}
function decodeScreenshot(data){
  if(typeof data!=='string'||data.length>Math.ceil(MAX_ARTIFACT_BYTES/3)*4)throw Error('Native screenshot byte limit exceeded')
  const bytes=Buffer.from(data,'base64')
  if(bytes.length<24||bytes.toString('hex',0,8)!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR')throw Error('Invalid native PNG screenshot')
  assertScreenshotPixels(bytes.readUInt32BE(16)*bytes.readUInt32BE(20))
  return bytes
}
async function capturePageScreenshot(context,{variableName}){
  const {driver}=context
  await assertSelectedTopLevel(context,'Screenshot')
  assertScreenshotPixels(await driver.executeScript(()=>document.documentElement.scrollWidth*document.documentElement.scrollHeight*devicePixelRatio*devicePixelRatio))
  const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
  const domain=await BrowsingContext.create(driver)
  const result=await domain.captureScreenshot({context:await driver.getWindowHandle(),origin:'document',format:{type:'image/png'}})
  await saveArtifact(context,variableName,'screenshot.png',decodeScreenshot(result.data),'screenshot')
}
async function captureElementScreenshot(context,{elementName,variableName}){
  const {driver}=context
  await assertSelectedTopLevel(context,'Screenshot')
  const element=await one(driver,elementName)
  if(!await element.isDisplayed())throw Error('Screenshot target is not displayed')
  const rect=await element.getRect(),ratio=await driver.executeScript(()=>devicePixelRatio)
  assertScreenshotPixels(rect.width*rect.height*ratio*ratio)
  await saveArtifact(context,variableName,'screenshot.png',decodeScreenshot(await element.takeScreenshot()),'screenshot')
}
async function setupDownloadStaging(context){
  if(process.env.APPRAISE_NATIVE_POLICY!=='1')throw Error('Native downloads require the qualified HTTP loopback read-only policy')
  if(typeof artifactFsFlags.O_NOFOLLOW!=='number')throw Error('Native download no-follow file opening unavailable on this platform')
  const {driver,artifacts:state}=context
  const {Browser}=require('selenium-webdriver/bidi/generated/browser')
  const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
  state.root??=await artifactDir(artifactPath.join(process.cwd(),'native-artifacts-'))
  state.quarantine=artifactPath.join(state.root,'quarantine')
  await artifactMkdir(state.quarantine,{mode:0o700})
  state.browser=await Browser.create(driver)
  const domain=await BrowsingContext.create(driver)
  await state.browser.setDownloadBehavior({downloadBehavior:{type:'denied'}})
  await domain.addCallback({method:'browsingContext.downloadWillBegin'},event=>{
    const active=state.activeDownload
    if(!active)return
    if(active.begin||typeof event?.download!=='string'||typeof event?.suggestedFilename!=='string'||event.context!==active.context||typeof event.url!=='string'){
      active.error='Invalid or ambiguous native download start';return
    }
    try{
      if(new URL(event.url).origin!==new URL(context.baseURL).origin||new URL(event.url).protocol!=='http:'||!portableArtifactName(event.suggestedFilename))throw Error()
    }catch{active.error='Native download destination or name unsupported';return}
    active.begin=event
  })
  await domain.addCallback({method:'browsingContext.downloadEnd'},event=>{
    const active=state.activeDownload
    if(!active)return
    if(active.end||!active.begin||event?.download!==active.begin.download||event.context!==active.context||event.status!=='complete'||typeof event.filepath!=='string'){
      active.error='Native download did not complete unambiguously';return
    }
    active.end=event
  })
}
async function readOwnedDownload(file,limit){
  const info=await artifactStat(file)
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>limit)throw Error('Native download byte limit or file type exceeded')
  const handle=await artifactOpen(file,artifactFsFlags.O_RDONLY|artifactFsFlags.O_NOFOLLOW)
  try{
    const current=await handle.stat()
    if(!current.isFile()||current.nlink!==1||current.ino!==info.ino||current.dev!==info.dev||current.size!==info.size)throw Error('Native download identity changed')
    const bytes=Buffer.alloc(info.size)
    let offset=0
    while(offset<bytes.length){
      const r=await handle.read(bytes,offset,bytes.length-offset,offset)
      if(!r.bytesRead)throw Error('Native download length changed')
      offset+=r.bytesRead
    }
    if((await handle.read(Buffer.alloc(1),0,1,offset)).bytesRead)throw Error('Native download byte limit or length exceeded')
    return bytes
  }finally{await handle.close()}
}
async function nativeBidiClickTarget(context,elementName,window,observeMutationActivation=false){
  const {driver}=context
  const element=await one(driver,elementName)
  if(!await element.isDisplayed()||!await element.isEnabled())throw Error('Native pointer target is not interactable')
  // Classic element.click blocks ChromeDriver's command queue while a
  // native interception awaits a decision. Use native BiDi pointer action,
  // preserving visible, enabled, unobstructed in-view center semantics.
  const point=await driver.executeScript(e=>{
    e.scrollIntoView({block:'center',inline:'center',behavior:'instant'})
    const r=e.getBoundingClientRect(),left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom)
    if(right<=left||bottom<=top)return null
    const x=Math.floor((left+right)/2),y=Math.floor((top+bottom)/2),hit=document.elementFromPoint(x,y)
    return hit&&(hit===e||e.contains(hit))?{x,y}:null
  },element)
  if(!point)throw Error('Native pointer target center is obstructed or outside viewport')
  const {Input}=require('selenium-webdriver/bidi/generated/input')
  const domain=await Input.create(driver)
  if(observeMutationActivation)context.policy.beginActivation(window)
  let completed=false
  try{
    await domain.performActions({context:window,actions:[{type:'pointer',id:'appraise-native-download-pointer',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:point.x,y:point.y,origin:'viewport'},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]})
    completed=true
  }finally{if(observeMutationActivation)context.policy.endActivation(window,completed)}
}
async function getDownload(context,elementName){
  const {driver,artifacts:state,signal}=context
  if(!state.browser||state.activeDownload||state.items.size>=MAX_CASE_FILES)throw Error('Native download not available')
  await assertSelectedTopLevel(context,'Download')
  const active={context:await driver.getWindowHandle(),folder:await artifactDir(artifactPath.join(state.quarantine,'attempt-'))}
  state.activeDownload=active
  const limit=Math.min(MAX_ARTIFACT_BYTES,MAX_CASE_BYTES-state.bytes)
  try{
    await state.browser.setDownloadBehavior({downloadBehavior:{type:'allowed',destinationFolder:active.folder}})
    if(elementName!==undefined)await nativeBidiClickTarget(context,elementName,active.context)
    const until=Date.now()+10000
    while(!active.end){
      await context.policy.check()
      if(active.error)throw Error(active.error)
      const files=await artifactList(active.folder)
      if(files.length>2)throw Error('Native download output ambiguous')
      for(const name of files){
        const info=await artifactStat(artifactPath.join(active.folder,name)).catch(()=>null)
        if(info&&(!info.isFile()||info.isSymbolicLink()||info.size>limit))throw Error('Native download byte limit or file type exceeded')
      }
      if(Date.now()>=until)throw Error('Native download event timed out')
      await sleep(50,undefined,{signal})
    }
    if(active.error)throw Error(active.error)
    const file=artifactPath.resolve(active.end.filepath)
    if(artifactPath.dirname(file)!==active.folder)throw Error('Native download path is outside owned quarantine')
    const bytes=await readOwnedDownload(file,limit)
    return {filename:active.begin.suggestedFilename,bytes}
  }finally{
    state.activeDownload=null
    await state.browser.setDownloadBehavior({downloadBehavior:{type:'denied'}})
    // Remove only files from the dedicated browser quarantine. If a browser
    // still has an open handle, final cleanup runs after actual driver.quit.
    await artifactRemove(active.folder,{recursive:true,force:true})
  }
}
async function clickAndStoreDownload(context,{elementName,variableName}){
  const item=await getDownload(context,elementName)
  await saveArtifact(context,variableName,item.filename,item.bytes,'download')
}
async function waitAndStoreDownload(context,{variableName}){
  const item=await getDownload(context)
  await saveArtifact(context,variableName,item.filename,item.bytes,'download')
}
async function clickAndWaitForDownload(context,{elementName,filenameVariable,pathVariable}){
  const item=await getDownload(context,elementName)
  await saveArtifact(context,pathVariable,item.filename,item.bytes,'artifactPath')
  store(context,filenameVariable,item.filename)
}
function ownedArtifact(context,name,type){
  const value=context.variables.get(name)
  if(!value||value.type!==type)return undefined
  const item=context.artifacts.items.get(value.id)
  return item&&item.type===type&&item.committed?item:undefined
}
async function assertDownloadedFilename(context,{variableName,expected}){assert.equal(stored(context,variableName),expected)}
async function assertStoredDownloadFilename(context,{variableName,expected}){
  const item=ownedArtifact(context,variableName,'download')
  if(!item)throw Error('Typed native download unavailable')
  assert.equal(item.filename,expected)
}
async function availableArtifact(context,variableName){
  const item=ownedArtifact(context,variableName,'artifactPath')
  if(!item)return
  const bytes=await readOwnedDownload(item.file,MAX_ARTIFACT_BYTES).catch(()=>null)
  if(!bytes||bytes.length!==item.bytes||artifactHash('sha256').update(bytes).digest('hex')!==item.sha256)return
  return item
}
async function assertOwnedDownloadPath(context,{variableName}){assert.ok(await availableArtifact(context,variableName),'Owned staged download unavailable')}
async function uploadOwnedDownload(context,{elementName,variableName}){
  const {driver}=context
  await assertSelectedTopLevel(context,'Upload')
  const item=await availableArtifact(context,variableName)
  if(!item)throw Error('Reviewed stored file is not an owned download artifact')
  const element=await one(driver,elementName)
  if(await element.getTagName()!=='input'||await element.getAttribute('type')!=='file')throw Error('Expected native file input')
  await element.sendKeys(item.file)
}
async function saveReviewedDownload(context,{downloadVariable,targetPath}){
  const item=ownedArtifact(context,downloadVariable,'download')
  if(!item)throw Error('Expected a committed typed download')
  const filename=targetPath.startsWith('artifact:')?targetPath.slice(9):''
  if(!portableArtifactName(filename))throw Error('Invalid owned artifact destination')
  const state=context.artifacts
  state.destinations??=new Set()
  const key=filename.toLowerCase()
  if(state.destinations.has(key))throw Error('Owned artifact destination already assigned')
  const bytes=await readOwnedDownload(item.file,MAX_ARTIFACT_BYTES)
  if(bytes.length!==item.bytes||artifactHash('sha256').update(bytes).digest('hex')!==item.sha256)throw Error('Owned download bytes changed')
  await saveArtifact(context,null,filename,bytes,'download')
  state.destinations.add(key)
}
async function stageReviewedFixture(context,filePath){
  const match=/^fixture:([^:]+):(sha256:[a-f0-9]{64})$/.exec(filePath)
  if(!match||!portableArtifactName(match[1]))throw Error('Invalid reviewed fixture reference')
  const binding=context.fixtures?.find(f=>f.name===match[1]&&f.sha256===match[2])
  if(!binding)throw Error('Reviewed fixture binding unavailable')
  const bytes=Buffer.from(binding.base64,'base64')
  if(bytes.length>1024*1024||bytes.toString('base64')!==binding.base64||'sha256:'+artifactHash('sha256').update(bytes).digest('hex')!==binding.sha256)throw Error('Reviewed fixture bytes do not match binding')
  context.fixtureDirectory??=await artifactDir(artifactPath.join(process.cwd(),'native-fixtures-'))
  const temp=await artifactDir(artifactPath.join(context.fixtureDirectory,'upload-'))
  const file=artifactPath.join(temp,binding.name)
  await artifactWrite(file,bytes,{flag:'wx',mode:0o600})
  const check=await readOwnedDownload(file,1024*1024)
  if(!check.equals(bytes))throw Error('Staged fixture bytes changed')
  return file
}
async function uploadReviewedFixtures(context,elementName,references){
  const {driver}=context
  await assertSelectedTopLevel(context,'Fixture upload')
  const element=await one(driver,elementName)
  if(await element.getTagName()!=='input'||await element.getAttribute('type')!=='file')throw Error('Expected native file input')
  if(references.length>16||new Set(references).size!==references.length||
    references.length>1&&!await element.getProperty('multiple'))throw Error('Multiple fixtures require a multiple file input')
  try{
    // File input WebDriver clear is not uniformly implemented; fixed DOM empty assignment
    // is the browser-defined clear operation and cannot select a local file.
    await driver.executeScript(e=>{if(e.files.length){e.value='';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))}},element)
    if(references.length){
      const files=[]
      for(const ref of references)files.push(await stageReviewedFixture(context,ref))
      context.signal.throwIfAborted()
      await element.sendKeys(files.join('\\n'))
    }
    const actual=await driver.executeScript(e=>Array.from(e.files,f=>f.name),element)
    assert.deepEqual(actual,references.map(value=>value.split(':')[1]),'Native fixture selection did not match reviewed basenames')
  }catch{throw Error('Reviewed native fixture could not be staged or uploaded')}
}
async function uploadReviewedFixture(context,{elementName,filePath}){await uploadReviewedFixtures(context,elementName,[filePath])}
async function cleanupArtifactQuarantine(context){
  if(context.fixtureDirectory)await artifactRemove(context.fixtureDirectory,{recursive:true,force:true})
  if(context.artifacts.quarantine)await artifactRemove(context.artifacts.quarantine,{recursive:true,force:true})
}
Object.assign(module.exports,{beginArtifactStep,endArtifactStep,verifyArtifactStep,capturePageScreenshot,captureElementScreenshot,writeArtifactManifest,setupDownloadStaging,cleanupArtifactQuarantine,clickAndStoreDownload,clickAndWaitForDownload,waitAndStoreDownload,assertDownloadedFilename,assertStoredDownloadFilename,assertOwnedDownloadPath,uploadOwnedDownload,saveReviewedDownload,uploadReviewedFixture})
`
