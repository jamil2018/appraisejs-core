import { advancedArtifactOperations, type AdvancedArtifactOperation } from './advanced-artifact-contracts'
import type { PlaywrightNativeFunction } from './playwright-coverage'
const action = (id: AdvancedArtifactOperation, body: string): PlaywrightNativeFunction => ({
  name: advancedArtifactOperations[id].name,
  body,
})
export const playwrightAdvancedArtifactFunctions: Record<AdvancedArtifactOperation, PlaywrightNativeFunction> = {
  'artifact.file.assert.json.equals': action(
    'artifact.file.assert.json.equals',
    'await advancedExpect(async()=>advanced.assertJson(await advancedReadArtifact(state,input.variableName,false),input.pointer,input.expectedJson))',
  ),
  'artifact.file.assert.csv.cell': action(
    'artifact.file.assert.csv.cell',
    'await advancedExpect(async()=>advanced.assertCsv(await advancedReadArtifact(state,input.variableName,false),input.row,input.column,input.expected))',
  ),
  'artifact.file.assert.pdf.contains': action(
    'artifact.file.assert.pdf.contains',
    'await advancedExpect(async()=>advanced.assertPdf(await advancedReadArtifact(state,input.variableName,false),input.expected))',
  ),
  'browser.visual.capture.stable': action(
    'browser.visual.capture.stable',
    `if(new URL(page.url()).origin!==new URL(baseURL).origin || state.variables.has(input.variableName))throw Error('Stable visual target or output unavailable.');
    const verify=async()=>{const dimensions=await page.evaluate(async()=>{
      await Promise.race([document.fonts.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('Fonts are not ready.')),5000))]);
      return {width:innerWidth,height:innerHeight,ratio:devicePixelRatio,fonts:document.fonts.status};
    });if(dimensions.width!==input.viewportWidth||dimensions.height!==input.viewportHeight||dimensions.ratio!==1||dimensions.fonts!=='loaded')throw Error('Reviewed viewport, font or pixel ratio not stable.');};
    await verify();const target=page.locator(input.elementName);
    if(await target.count()!==1)throw Error('Stable visual target must be unique.');
    const capture=async()=>{const box=await target.boundingBox();if(!box||box.width*box.height>4*1024*1024)throw Error('Visual element pixel limit exceeded.');return target.screenshot({timeout:5000});};
    const first=await capture();await new Promise(resolve=>setTimeout(resolve,input.settleMs));await verify();
    const second=await capture();advanced.assertStablePixels(first,second);await storeScreenshot(state,input.variableName,second,stepId)`,
  ),
  'browser.visual.compare.baseline': action(
    'browser.visual.compare.baseline',
    `const bytes=await advancedReadArtifact(state,input.variableName,true);
    const baseline=reviewedFixturePayload(input.baselineRef).buffer;
    const result=advanced.comparePng(bytes,baseline,input.channelTolerance);
    if(state.variables.has(input.comparisonVariable)||state.variables.has(input.diffVariable))throw Error('Advanced comparison output variable already assigned.');
    await storeScreenshot(state,input.diffVariable,result.diff,stepId);
    state.variables.set(input.comparisonVariable,{type:'visualComparison',value:result.metrics});
    recordAdvancedMetrics(state,stepId,'visual',result.metrics)`,
  ),
  'browser.visual.assert.comparison': action(
    'browser.visual.assert.comparison',
    'await advancedExpect(()=>advanced.assertVisual(advancedMetric(state,input.comparisonVariable,"visualComparison"),input.maxDiffRatio))',
  ),
  'browser.accessibility.scan': action(
    'browser.accessibility.scan',
    `if(new URL(page.url()).origin!==new URL(baseURL).origin)throw Error('Accessibility target outside reviewed origin.');
    if(state.variables.has(input.scanVariable))throw Error('Accessibility output variable already assigned.');
    await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});
    const result=await page.evaluate(async selector=>{
      const matches=document.querySelectorAll(selector);
      if(matches.length!==1 || window.axe?.version!=='4.14.1')throw Error('Accessibility scope unavailable.');
      const results=await Promise.race([window.axe.run(matches[0],{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},iframes:false}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Accessibility scan timed out.')),10000))]);
      return {violations:results.violations.map(r=>({id:r.id,nodes:r.nodes.map(()=>({}))})),incomplete:results.incomplete.map(r=>({id:r.id,nodes:r.nodes.map(()=>({}))})),passes:results.passes.map(()=>({})),inapplicable:results.inapplicable.map(()=>({}))};
    },input.elementName);
    const metrics=advanced.accessibilityMetrics(result);
    state.variables.set(input.scanVariable,{type:'accessibilityScan',value:metrics});
    recordAdvancedMetrics(state,stepId,'accessibility',metrics)`,
  ),
  'browser.accessibility.assert.scan': action(
    'browser.accessibility.assert.scan',
    'await advancedExpect(()=>advanced.assertAccessibility(advancedMetric(state,input.scanVariable,"accessibilityScan"),input.maxViolations,input.maxIncomplete))',
  ),
}
export const playwrightAdvancedArtifactSource = String.raw`
const advanced = require('./advanced-artifact-runtime.cjs');
async function advancedExpect(run){try{await run()}catch(error){if(error?.code==='ERR_ASSERTION')expect('reviewed assertion differs').toBe('reviewed assertion matches');throw error}}
function advancedMetric(state,name,type){
  const item=state.variables.get(name);if(!item||item.type!==type)throw Error('Required advanced metric unavailable.');return item.value;
}
function recordAdvancedMetrics(state,stepId,kind,metrics){
  state.annotations.push({type:'appraise.advancedMetrics',description:JSON.stringify({caseId:state.artifactCaseId,stepId,kind,metrics})});
}
async function advancedReadArtifact(state,name,screenshot){
  const item=state.variables.get(name);
  const type=item?.type;
  if(screenshot?type!=='screenshot':!['download','artifactPath'].includes(type))throw Error('Expected typed owned artifact.');
  const path=type==='download'?item.value.path:type==='artifactPath'?item.value:item.path;
  const receipt=state.artifactReceipts?.get(path);
  if(!state.artifactPaths?.has(path)||!receipt||receipt.kind!==(screenshot?'screenshot':'download')||receipt.size>(screenshot?16*1024*1024:1024*1024))throw Error('Expected committed bounded artifact.');
  await checkArtifactAncestors(path);
  if(!Number.isInteger(artifactFSFlags.O_NOFOLLOW))throw Error('Artifact no-follow unavailable.');
  const handle=await openOwnedArtifact(path,artifactFSFlags.O_RDONLY|artifactFSFlags.O_NOFOLLOW);
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.nlink!==1||before.size!==receipt.size)throw Error('Owned artifact changed.');
    const buffer=Buffer.alloc(receipt.size+1);let offset=0;while(offset<buffer.length){const result=await handle.read(buffer,offset,buffer.length-offset,offset);if(!result.bytesRead)break;offset+=result.bytesRead;} const bytes=buffer.subarray(0,offset);
    const after=await handle.stat(),current=await statOwnedArtifact(path);
    if(bytes.length!==receipt.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||current.isSymbolicLink()||current.dev!==before.dev||current.ino!==before.ino||'sha256:'+artifactHash('sha256').update(bytes).digest('hex')!==receipt.sha256)throw Error('Owned artifact changed.');
    return bytes;
  }finally{await handle.close();}
}
`
