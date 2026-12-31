import type { PlaywrightNativeFunction } from './playwright-coverage'

const action = (name: string, body: string, mutates = false): PlaywrightNativeFunction => ({
  name,
  body,
  ...(mutates ? { mutates: true } : {}),
})
const captureClick =
  "const [download] = await Promise.all([page.waitForEvent('download',{timeout:10000}),page.locator(input.elementName).click()])"
export const artifactStagingFunctions: Record<string, PlaywrightNativeFunction> = {
  'browser.downloads.click.and.store.download': action(
    'clickAndStoreDownload',
    `${captureClick}; await storeOwnedDownload(state,input.variableName,download)`,
    true,
  ),
  'browser.downloads.wait.for.download.event': action(
    'waitAndStoreDownload',
    "const download = await page.waitForEvent('download',{timeout:10000}); await storeOwnedDownload(state,input.variableName,download)",
  ),
  'browser.downloads.click.and.wait.for.download': action(
    'clickAndStoreDownloadedFile',
    `${captureClick}; const item = await stageOwnedDownload(state,download); putVariable(state,input.filenameVariable,item.filename); state.variables.set(input.pathVariable,{type:'artifactPath',value:item.path})`,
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
    `const pixels=await page.evaluate(()=>document.documentElement.scrollWidth*document.documentElement.scrollHeight*devicePixelRatio*devicePixelRatio); assertScreenshotSize(pixels); await storeScreenshot(state,input.variableName,await page.screenshot({fullPage:true}))`,
  ),
  'browser.pointer.capture.element.screenshot': action(
    'captureElementScreenshot',
    `const target=page.locator(input.elementName); const box=await target.boundingBox(); if(!box)throw Error('Screenshot target is unavailable.'); const ratio=await page.evaluate(()=>devicePixelRatio); assertScreenshotSize(box.width*box.height*ratio*ratio); await storeScreenshot(state,input.variableName,await target.screenshot())`,
  ),
}

// Staged files are native runtime outputs, never source or review inputs.
// Paths are created only by Playwright's private per-test outputPath helper;
// even server-provided filenames must be portable single basenames.
export const artifactStagingSource = `const { randomUUID: artifactUUID } = require('node:crypto')
const { mkdir: makeArtifactDirectory, lstat: statOwnedArtifact, rm: removeArtifact, writeFile: writeArtifact } = require('node:fs/promises')
const { createWriteStream: writeArtifactStream } = require('node:fs')
const { dirname: artifactDirname } = require('node:path')
const { Transform: BoundArtifactBytes } = require('node:stream')
const { pipeline: copyArtifactStream } = require('node:stream/promises')
const MAX_ARTIFACT_BYTES = 16*1024*1024
const MAX_CASE_BYTES = 32*1024*1024
const MAX_CASE_FILES = 16

function initializeArtifactStaging(state, outputPath) {
  state.outputPath = outputPath
  state.artifactPaths = new Set()
  state.artifactBytes = 0
}
function artifactDestination(state, filename) {
  if (!state.outputPath || state.artifactPaths.size >= MAX_CASE_FILES)
    throw Error('Native per-case artifact output limit reached.')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(filename) || filename === '.' || filename === '..')
    throw Error('Download name is not a portable artifact basename.')
  return state.outputPath('native-artifacts',artifactUUID(),filename)
}
function reserveArtifactBytes(state, bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_ARTIFACT_BYTES || state.artifactBytes+bytes > MAX_CASE_BYTES)
    throw Error('Native artifact byte limit exceeded.')
}
function rememberArtifact(state, path, bytes) {
  reserveArtifactBytes(state,bytes)
  state.artifactPaths.add(path)
  state.artifactBytes += bytes
}
async function stageOwnedDownload(state, download) {
  const filename=download.suggestedFilename()
  const path=artifactDestination(state,filename)
  await makeArtifactDirectory(artifactDirname(path),{recursive:true,mode:0o700})
  let bytes=0
  try {
    const stream=await download.createReadStream()
    if(!stream)throw Error('Native download stream is unavailable.')
    await copyArtifactStream(stream,new BoundArtifactBytes({transform(chunk, encoding, done){
      try { bytes+=chunk.length;reserveArtifactBytes(state,bytes);done(null,chunk) }
      catch(error){done(error)}
    }}),writeArtifactStream(path,{flags:'wx',mode:0o600}))
    if(await download.failure())throw Error('Native download did not complete.')
    rememberArtifact(state,path,bytes)
    return {filename,path,bytes,download}
  } catch {
    await removeArtifact(path,{force:true})
    throw Error('Native download failed or exceeded bounded artifact staging.')
  }
}
async function storeOwnedDownload(state,name,download) {
  const item=await stageOwnedDownload(state,download)
  state.variables.set(name,{type:'download',value:item})
}
async function ownedArtifactAvailable(state,name) {
  const item=state.variables.get(name)
  if(!item || item.type!=='artifactPath' || !state.artifactPaths?.has(item.value))return false
  const info=await statOwnedArtifact(item.value).catch(()=>undefined)
  return !!info && info.isFile() && !info.isSymbolicLink() && info.size <= MAX_ARTIFACT_BYTES
}
async function ownedArtifactPath(state,name) {
  if(!await ownedArtifactAvailable(state,name))throw Error('Reviewed stored file is not an available owned download artifact.')
  return state.variables.get(name).value
}
function assertScreenshotSize(pixels) {
  if(!Number.isFinite(pixels)||pixels<=0||pixels>16*1024*1024)throw Error('Native screenshot pixel limit exceeded.')
}
async function storeScreenshot(state,name, bytes) {
  reserveArtifactBytes(state,bytes.length)
  const path=artifactDestination(state,'screenshot.png')
  await makeArtifactDirectory(artifactDirname(path),{recursive:true,mode:0o700})
  try {
    await writeArtifact(path,bytes,{flag:'wx',mode:0o600})
    rememberArtifact(state,path,bytes.length)
    // Keep the original base64 result typed and private; ordinary string
    // consumers cannot use or log it. AppraiseJS report ingestion is separate.
    state.variables.set(name,{type:'screenshot',value:bytes.toString('base64'),path})
  } catch {
    await removeArtifact(path,{force:true})
    throw Error('Native screenshot staging failed.')
  }
}
`
