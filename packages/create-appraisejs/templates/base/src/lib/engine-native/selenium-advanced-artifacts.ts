import { advancedArtifactOperations } from './advanced-artifact-contracts'
export const seleniumAdvancedArtifactOperations = Object.entries(advancedArtifactOperations).map(
  ([id, def]) => [id, def.inputs, def.name, false] as const,
)
export const seleniumAdvancedArtifactSource = String.raw`
const advanced = require('./advanced-artifact-runtime.cjs');
async function advancedReadArtifact(context,name,screenshot){
  const ref=context.variables.get(name);
  const type=ref?.type;
  if(screenshot?type!=='screenshot':!['download','artifactPath'].includes(type))throw Error('Expected typed owned artifact.');
  const item=ownedArtifact(context,name,type);
  if(!item)throw Error('Expected committed bounded artifact.');
  const bytes=await readOwnedDownload(item.file,screenshot?MAX_ARTIFACT_BYTES:1024*1024);
  if(bytes.length!==item.bytes||artifactHash('sha256').update(bytes).digest('hex')!==item.sha256)throw Error('Owned artifact changed.');
  return bytes;
}
function advancedMetric(context,name,type){
  const item=context.variables.get(name);if(!item||item.type!==type)throw Error('Required advanced metric unavailable.');return item.value;
}
async function assertStagedJson(context,input){advanced.assertJson(await advancedReadArtifact(context,input.variableName,false),input.pointer,input.expectedJson)}
async function assertStagedCsvCell(context,input){advanced.assertCsv(await advancedReadArtifact(context,input.variableName,false),input.row,input.column,input.expected)}
async function assertStagedPdfContains(context,input){await advanced.assertPdf(await advancedReadArtifact(context,input.variableName,false),input.expected)}
async function captureStableVisual(context,input){
  await assertSelectedTopLevel(context,'Stable visual');
  if(context.variables.has(input.variableName))throw Error('Stable visual output variable already assigned.');
  const verify=async()=>{
    const dimensions=await context.driver.executeAsyncScript(function(done){
      Promise.race([document.fonts.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error()),5000))]).then(()=>done({width:innerWidth,height:innerHeight,ratio:devicePixelRatio,fonts:document.fonts.status}),()=>done(null));
    });
    if(!dimensions||dimensions.width!==input.viewportWidth||dimensions.height!==input.viewportHeight||dimensions.ratio!==1||dimensions.fonts!=='loaded')throw Error('Reviewed viewport, font or pixel ratio not stable.');
  };
  const element=await one(context.driver,input.elementName);
  const capture=async()=>{const box=await element.getRect();if(!await element.isDisplayed()||box.width*box.height>4*1024*1024)throw Error('Visual element unavailable or oversized.');return decodeScreenshot(await element.takeScreenshot());};
  await verify();const first=await capture();await sleep(input.settleMs,undefined,{signal:context.signal});await verify();const second=await capture();advanced.assertStablePixels(first,second);
  await saveArtifact(context,input.variableName,'screenshot.png',second,'screenshot');
}
async function compareVisualBaseline(context,input){
  const bytes=await advancedReadArtifact(context,input.variableName,true);
  const match=/^fixture:([^:]+):(sha256:[a-f0-9]{64})$/.exec(input.baselineRef);
  if(!match||!portableArtifactName(match[1]))throw Error('Invalid visual baseline binding.');
  const binding=context.fixtures?.find(file=>file.name===match[1]&&file.sha256===match[2]);
  if(!binding)throw Error('Visual baseline binding unavailable.');
  const baseline=Buffer.from(binding.base64,'base64');
  if(baseline.length>1024*1024||baseline.toString('base64')!==binding.base64||'sha256:'+artifactHash('sha256').update(baseline).digest('hex')!==match[2])throw Error('Visual baseline binding changed.');
  const result=advanced.comparePng(bytes,baseline,input.channelTolerance);
  if(context.variables.has(input.comparisonVariable)||context.variables.has(input.diffVariable))throw Error('Advanced comparison output variable already assigned.');
  await saveArtifact(context,input.diffVariable,'screenshot.png',result.diff,'screenshot');
  context.variables.set(input.comparisonVariable,{type:'visualComparison',value:result.metrics});
  context.advancedMetrics={kind:'visual',metrics:result.metrics};
}
async function assertVisualComparison(context,input){advanced.assertVisual(advancedMetric(context,input.comparisonVariable,'visualComparison'),input.maxDiffRatio)}
async function scanAccessibility(context,input){
  await assertSelectedTopLevel(context,'Accessibility');
  if(context.variables.has(input.scanVariable))throw Error('Accessibility output variable already assigned.');
  await context.driver.executeScript(require('axe-core').source);
  const result=await context.driver.executeAsyncScript(function(selector,done){
    (async()=>{
      const matches=document.querySelectorAll(selector);
      if(matches.length!==1||window.axe?.version!=='4.14.1')throw Error();
      const results=await Promise.race([window.axe.run(matches[0],{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},iframes:false}),new Promise((_,reject)=>setTimeout(()=>reject(Error()),10000))]);
      return {violations:results.violations.map(r=>({id:r.id,nodes:r.nodes.map(()=>({}))})),incomplete:results.incomplete.map(r=>({id:r.id,nodes:r.nodes.map(()=>({}))})),passes:results.passes.map(()=>({})),inapplicable:results.inapplicable.map(()=>({}))};
    })().then(done,()=>done(null));
  },input.elementName);
  if(!result)throw Error('Accessibility scan unavailable.');
  const metrics=advanced.accessibilityMetrics(result);
  context.variables.set(input.scanVariable,{type:'accessibilityScan',value:metrics});
  context.advancedMetrics={kind:'accessibility',metrics};
}
async function assertAccessibilityScan(context,input){advanced.assertAccessibility(advancedMetric(context,input.scanVariable,'accessibilityScan'),input.maxViolations,input.maxIncomplete)}
Object.assign(module.exports,{assertStagedJson,assertStagedCsvCell,assertStagedPdfContains,captureStableVisual,compareVisualBaseline,assertVisualComparison,scanAccessibility,assertAccessibilityScan});
`
