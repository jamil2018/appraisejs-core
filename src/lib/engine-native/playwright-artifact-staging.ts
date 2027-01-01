import { createHash } from 'node:crypto'
import type { PlaywrightNativeFunction } from './playwright-coverage'

const action = (name: string, body: string, mutates = false): PlaywrightNativeFunction => ({
  name,
  body,
  ...(mutates ? { mutates: true } : {}),
})
const captureClick =
  "const [download] = await Promise.all([page.waitForEvent('download',{timeout:10000}),page.locator(input.elementName).click()])"
export const fixtureReference = /^fixture:([A-Za-z0-9][A-Za-z0-9._-]{0,127}):sha256:([a-f0-9]{64})$/
export const artifactReference = /^artifact:([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/
export type PlaywrightFixtureBinding = { name: string; sha256: string; base64: string }
export function portableFixtureName(name: string) {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) &&
    !name.endsWith('.') &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(name)
  )
}
export function validateFixtureBindings(input: PlaywrightFixtureBinding[] = []) {
  if (!Array.isArray(input) || input.length > 16) throw Error('Invalid reviewed fixture bindings.')
  const bindings = new Map<string, PlaywrightFixtureBinding>()
  let total = 0
  for (const item of input) {
    if (
      !item ||
      typeof item.name !== 'string' ||
      !portableFixtureName(item.name) ||
      typeof item.base64 !== 'string' ||
      item.base64.length > 4 * Math.ceil((1024 * 1024) / 3) ||
      typeof item.sha256 !== 'string' ||
      bindings.has(item.name.toLowerCase())
    )
      throw Error('Invalid or duplicate reviewed fixture binding.')
    const bytes = Buffer.from(item.base64, 'base64')
    total += bytes.length
    if (
      bytes.toString('base64') !== item.base64 ||
      bytes.length > 1024 * 1024 ||
      total > 4 * 1024 * 1024 ||
      item.sha256 !== 'sha256:' + createHash('sha256').update(bytes).digest('hex')
    )
      throw Error('Reviewed fixture bytes do not match their bounded hash.')
    bindings.set(item.name.toLowerCase(), { name: item.name, sha256: item.sha256, base64: item.base64 })
  }
  return bindings
}
export function resolveFixtureReference(ref: unknown, bindings: Map<string, PlaywrightFixtureBinding>) {
  const match = typeof ref === 'string' && fixtureReference.exec(ref)
  if (!match || !portableFixtureName(match[1])) throw Error('Upload requires a portable reviewed fixture reference.')
  const found = bindings.get(match[1].toLowerCase())
  if (!found || found.name !== match[1] || found.sha256 !== 'sha256:' + match[2])
    throw Error('Upload fixture is absent or does not match the reviewed hash.')
  return found
}
export const artifactStagingFunctions: Record<string, PlaywrightNativeFunction> = {
  'browser.forms.upload.file': action(
    'uploadReviewedFixture',
    `if(new URL(page.url()).origin!==new URL(baseURL).origin)throw Error('Upload page is outside the selected environment.'); await page.locator(input.elementName).setInputFiles(reviewedFixturePayload(input.filePath))`,
    true,
  ),
  'browser.downloads.save.download.to.path': action(
    'saveDownloadToOwnedDestination',
    'await copyOwnedDownload(state,input.downloadVariable,input.targetPath,stepId)',
  ),
  'browser.downloads.click.and.store.download': action(
    'clickAndStoreDownload',
    `${captureClick}; await storeOwnedDownload(state,input.variableName,download,stepId)`,
    true,
  ),
  'browser.downloads.wait.for.download.event': action(
    'waitAndStoreDownload',
    "const download = await page.waitForEvent('download',{timeout:10000}); await storeOwnedDownload(state,input.variableName,download,stepId)",
  ),
  'browser.downloads.click.and.wait.for.download': action(
    'clickAndStoreDownloadedFile',
    `${captureClick}; const item = await stageOwnedDownload(state,download,stepId); putVariable(state,input.filenameVariable,item.filename); state.variables.set(input.pathVariable,{type:'artifactPath',value:item.path})`,
    true,
  ),
  'browser.download.assertion.assert.downloaded.filename': action(
    'checkDownloadedFilename',
    "expect(readVariable(state,input.variableName,'string')).toBe(input.expected)",
  ),
  'browser.download.assertion.assert.stored.download.filename': action(
    'checkStoredDownloadFilename',
    "const item = state.variables.get(input.variableName); if(!item || item.type!=='download') throw Error('A typed native download is unavailable.'); expect(item.value.filename).toBe(input.expected)",
  ),
  'browser.download.assertion.assert.download.path.available': action(
    'checkOwnedDownloadPath',
    'expect(await ownedArtifactAvailable(state,input.variableName)).toBe(true)',
  ),
  'browser.forms.upload.stored.file': action(
    'uploadOwnedDownloadedFile',
    `if(new URL(page.url()).origin !== new URL(baseURL).origin) throw Error('Upload page is outside the selected environment.'); const file=await ownedArtifactPath(state,input.variableName); await page.locator(input.elementName).setInputFiles(file)`,
    true,
  ),
  'browser.data.diagnostics.capture.page.screenshot': action(
    'capturePageScreenshot',
    `const pixels=await page.evaluate(()=>document.documentElement.scrollWidth*document.documentElement.scrollHeight*devicePixelRatio*devicePixelRatio); assertScreenshotSize(pixels); await storeScreenshot(state,input.variableName,await page.screenshot({fullPage:true}),stepId)`,
  ),
  'browser.pointer.capture.element.screenshot': action(
    'captureElementScreenshot',
    `const target=page.locator(input.elementName); const box=await target.boundingBox(); if(!box)throw Error('Screenshot target is unavailable.'); const ratio=await page.evaluate(()=>devicePixelRatio); assertScreenshotSize(box.width*box.height*ratio*ratio); await storeScreenshot(state,input.variableName,await target.screenshot(),stepId)`,
  ),
}

// Staged files are native runtime outputs, never source or review inputs.
// Paths are created only by Playwright's private per-test outputPath helper;
// even server-provided filenames must be portable single basenames.
export const artifactStagingSource = `// appraise-native-artifact-custody: v1
const { randomUUID: artifactUUID, createHash: artifactHash } = require('node:crypto')
const { mkdir: makeArtifactDirectory, lstat: statOwnedArtifact, rm: removeArtifact, writeFile: writeArtifact, open: openOwnedArtifact } = require('node:fs/promises')
const { createWriteStream: writeArtifactStream, constants: artifactFSFlags } = require('node:fs')
const { dirname: artifactDirname, relative: artifactRelative, resolve: artifactResolve, sep: artifactSeparator } = require('node:path')
const { Transform: BoundArtifactBytes } = require('node:stream')
const { pipeline: copyArtifactStream } = require('node:stream/promises')
const MAX_ARTIFACT_BYTES = 16*1024*1024
const MAX_CASE_BYTES = 32*1024*1024
const MAX_CASE_FILES = 16

function initializeArtifactStaging(state, outputPath) {
  const cases=state.annotations.filter(a=>a.type==='appraise.caseId')
  if(cases.length!==1||typeof cases[0].description!=='string'||!cases[0].description)
    throw Error('Native artifact staging requires exact case identity.')
  state.artifactCaseId=cases[0].description
  state.outputPath = outputPath
  state.artifactPaths = new Set()
  state.artifactReceipts = new Map()
  state.artifactBytes = 0
}
function portableArtifactName(name) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)&&!name.endsWith('.')&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(name)
}
function reviewedFixturePayload(reference) {
  const match=/^fixture:([A-Za-z0-9][A-Za-z0-9._-]{0,127}):sha256:([a-f0-9]{64})$/.exec(reference)
  if(!match || !portableArtifactName(match[1]))throw Error('Invalid reviewed fixture reference.')
  const bindings=require('./native-fixtures.json')
  const matches=bindings.filter(item=>item.name===match[1]&&item.sha256==='sha256:'+match[2])
  if(matches.length!==1)throw Error('Reviewed fixture not available.')
  const bytes=Buffer.from(matches[0].base64,'base64')
  if(bytes.length>1024*1024||bytes.toString('base64')!==matches[0].base64||artifactHash('sha256').update(bytes).digest('hex')!==match[2])
    throw Error('Reviewed fixture bytes failed hash validation.')
  return {name:match[1],mimeType:'application/octet-stream',buffer:bytes}
}
function artifactDestination(state, filename) {
  if (!state.outputPath || state.artifactPaths.size >= MAX_CASE_FILES)
    throw Error('Native per-case artifact output limit reached.')
  if (!portableArtifactName(filename))
    throw Error('Download name is not a portable artifact basename.')
  const artifactId=artifactUUID()
  const path=state.outputPath('native-artifacts',artifactId,filename)
  const relativePath=artifactRelative(process.cwd(),path).split(artifactSeparator).join('/')
  const parts=relativePath.split('/')
  if(parts.length!==5||parts[0]!=='test-results'||!portableArtifactName(parts[1])||parts[2]!=='native-artifacts'||parts[3]!==artifactId||parts[4]!==filename)
    throw Error('Native staged artifact is outside the owned per-case output directory.')
  return {artifactId,path,relativePath,fileName:filename}
}
function reserveArtifactBytes(state, bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_ARTIFACT_BYTES || state.artifactBytes+bytes > MAX_CASE_BYTES)
    throw Error('Native artifact byte limit exceeded.')
}
async function checkArtifactAncestors(path) {
  let current=process.cwd()
  const parents=artifactRelative(current,artifactDirname(path)).split(artifactSeparator)
  for(const segment of parents){
    if(!segment||segment==='.'||segment==='..')throw Error('Unsafe native artifact directory.')
    current=artifactResolve(current,segment)
    const info=await statOwnedArtifact(current)
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('Unsafe native artifact directory.')
  }
}
async function inspectArtifact(path, expectedSize) {
  await checkArtifactAncestors(path)
  if(!Number.isInteger(artifactFSFlags.O_NOFOLLOW))throw Error('Native artifact custody requires no-follow file access.')
  const handle=await openOwnedArtifact(path,artifactFSFlags.O_RDONLY|artifactFSFlags.O_NOFOLLOW)
  try{
    const before=await handle.stat()
    if(!before.isFile()||before.nlink!==1||before.size!==expectedSize||before.size>MAX_ARTIFACT_BYTES)
      throw Error('Native artifact file size does not match staged bytes.')
    let bytes=0
    const hash=artifactHash('sha256')
    for await(const chunk of handle.createReadStream({autoClose:false,start:0,end:MAX_ARTIFACT_BYTES})){bytes+=chunk.length;if(bytes>MAX_ARTIFACT_BYTES)throw Error('Native artifact size exceeded.');hash.update(chunk)}
    const after=await handle.stat(),current=await statOwnedArtifact(path)
    if(bytes!==expectedSize||after.size!==before.size||after.mtimeMs!==before.mtimeMs||
       after.nlink!==1||current.nlink!==1||current.isSymbolicLink()||!current.isFile()||current.dev!==before.dev||current.ino!==before.ino||current.size!==before.size)
      throw Error('Native artifact bytes changed before receipt.')
    return 'sha256:'+hash.digest('hex')
  }finally{await handle.close()}
}
async function rememberArtifact(state, destination, bytes, kind, stepId) {
  reserveArtifactBytes(state,bytes)
  if(typeof stepId!=='string'||!stepId)throw Error('Native artifact lacks an exact Action step identity.')
  const sha256=await inspectArtifact(destination.path,bytes)
  const receipt={caseId:state.artifactCaseId,stepId,artifactId:destination.artifactId,kind,relativePath:destination.relativePath,fileName:destination.fileName,size:bytes,sha256}
  state.artifactPaths.add(destination.path)
  state.artifactReceipts.set(destination.path,receipt)
  state.artifactBytes += bytes
  state.annotations.push({type:'appraise.artifactReceipt',description:JSON.stringify(receipt)})
}
async function stageOwnedDownload(state, download, stepId) {
  const filename=download.suggestedFilename()
  const destination=artifactDestination(state,filename),path=destination.path
  await makeArtifactDirectory(artifactDirname(path),{recursive:true,mode:0o700})
  await checkArtifactAncestors(path)
  let bytes=0
  try {
    const stream=await download.createReadStream()
    if(!stream)throw Error('Native download stream is unavailable.')
    await copyArtifactStream(stream,new BoundArtifactBytes({transform(chunk, encoding, done){
      try { bytes+=chunk.length;reserveArtifactBytes(state,bytes);done(null,chunk) }
      catch(error){done(error)}
    }}),writeArtifactStream(path,{flags:'wx',mode:0o600}))
    if(await download.failure())throw Error('Native download did not complete.')
    await rememberArtifact(state,destination,bytes,'download',stepId)
    return {filename,path,bytes,download}
  } catch {
    await removeArtifact(path,{force:true})
    throw Error('Native download failed or exceeded bounded artifact staging.')
  }
}
async function storeOwnedDownload(state,name,download,stepId) {
  const item=await stageOwnedDownload(state,download,stepId)
  state.variables.set(name,{type:'download',value:item})
}
async function copyOwnedDownload(state,name,destinationRef,stepId) {
  const source=state.variables.get(name)
  const match=/^artifact:([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.exec(destinationRef)
  if(!match||!portableArtifactName(match[1])||!source||source.type!=='download')throw Error('Owned download and destination required.')
  const from=source.value.path,receipt=state.artifactReceipts.get(from)
  if(!receipt||receipt.kind!=='download'||await inspectArtifact(from,receipt.size)!==receipt.sha256)
    throw Error('Owned download failed custody verification.')
  const destination=artifactDestination(state,match[1])
  await makeArtifactDirectory(artifactDirname(destination.path),{recursive:true,mode:0o700})
  await checkArtifactAncestors(destination.path)
  reserveArtifactBytes(state,receipt.size)
  const handle=await openOwnedArtifact(from,artifactFSFlags.O_RDONLY|artifactFSFlags.O_NOFOLLOW)
  try {
    await copyArtifactStream(handle.createReadStream({autoClose:false,start:0,end:MAX_ARTIFACT_BYTES}),
      writeArtifactStream(destination.path,{flags:'wx',mode:0o600}))
    if(await inspectArtifact(destination.path,receipt.size)!==receipt.sha256)throw Error('Saved download bytes changed.')
    await rememberArtifact(state,destination,receipt.size,'download',stepId)
  } catch {
    await removeArtifact(destination.path,{force:true})
    throw Error('Owned download save failed.')
  } finally { await handle.close() }
}
async function ownedArtifactAvailable(state,name) {
  const item=state.variables.get(name)
  if(!item || item.type!=='artifactPath' || !state.artifactPaths?.has(item.value))return false
  const receipt=state.artifactReceipts?.get(item.value)
  if(!receipt||receipt.kind!=='download')return false
  try{return await inspectArtifact(item.value,receipt.size)===receipt.sha256}catch{return false}
}
async function ownedArtifactPath(state,name) {
  if(!await ownedArtifactAvailable(state,name))throw Error('Reviewed stored file is not an available owned download artifact.')
  return state.variables.get(name).value
}
function assertScreenshotSize(pixels) {
  if(!Number.isFinite(pixels)||pixels<=0||pixels>16*1024*1024)throw Error('Native screenshot pixel limit exceeded.')
}
async function storeScreenshot(state,name, bytes, stepId) {
  reserveArtifactBytes(state,bytes.length)
  const destination=artifactDestination(state,'screenshot.png'),path=destination.path
  await makeArtifactDirectory(artifactDirname(path),{recursive:true,mode:0o700})
  await checkArtifactAncestors(path)
  try {
    await writeArtifact(path,bytes,{flag:'wx',mode:0o600})
    await rememberArtifact(state,destination,bytes.length,'screenshot',stepId)
    // Keep the original base64 result typed and private; ordinary string
    // consumers cannot use or log it. AppraiseJS report ingestion is separate.
    state.variables.set(name,{type:'screenshot',value:bytes.toString('base64'),path})
  } catch {
    await removeArtifact(path,{force:true})
    throw Error('Native screenshot staging failed.')
  }
}
`
