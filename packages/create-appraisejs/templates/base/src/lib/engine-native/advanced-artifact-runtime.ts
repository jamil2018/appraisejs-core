// This literal is retained, hashed, and copied unchanged into both native package engines.
export const advancedArtifactRuntime = String.raw`'use strict';
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');
const { PNG } = require('pngjs');
const { parse: parseCsv } = require('csv-parse/sync');
const MAX_FILE = 1024 * 1024;
const MAX_PIXELS = 4 * 1024 * 1024;
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
function boundedBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_FILE) throw Error('Advanced file content exceeds bounded assertion input.');
  return bytes;
}
function utf8(bytes) {
  try { return new TextDecoder('utf-8', {fatal:true}).decode(boundedBytes(bytes)); }
  catch { throw Error('Expected bounded UTF-8 artifact.'); }
}
function jsonPointer(input, pointer) {
  if (pointer === '') return input;
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || /~(?![01])/.test(pointer)) throw Error('Invalid JSON pointer.');
  return pointer.slice(1).split('/').reduce((value, part) => {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(value) && !/^(?:0|[1-9][0-9]*)$/.test(key)) assert.fail('Missing JSON array address.');
    if (!value || typeof value !== 'object' || !Object.hasOwn(value,key)) assert.fail('JSON address is absent.');
    return value[key];
  }, input);
}
function assertJson(bytes, pointer, expectedJson) {
  let data, expected;
  try { data = JSON.parse(utf8(bytes)); expected = JSON.parse(expectedJson); } catch { throw Error('Expected valid JSON artifact and assertion literal.'); }
  if (!isDeepStrictEqual(jsonPointer(data,pointer), expected)) assert.fail('JSON value differs from reviewed assertion.');
}
function assertCsv(bytes,row,column,expected) {
  let records; try { records=parseCsv(utf8(bytes),{bom:true,skip_empty_lines:false,max_record_size:65536,relax_column_count:false}); } catch { throw Error('Expected well-formed bounded comma-separated artifact.'); }
  if (records.length < 2 || records.length > 10001 || records[0].length > 256 || new Set(records[0]).size !== records[0].length) throw Error('CSV header or row bounds invalid.');
  const index=records[0].indexOf(column);
  if (index<0 || !records[row+1] || records[row+1][index] !== expected) assert.fail('CSV cell differs from reviewed assertion.');
}
async function assertPdf(bytes, expected) {
  boundedBytes(bytes);
  if (!bytes.subarray(0,5).equals(Buffer.from('%PDF-'))) throw Error('Expected PDF content.');
  // Fixed local worker source, no executable user input. Worker memory/time bounded.
  let worker;
  try {
    const extracted=await new Promise((resolve,reject)=>{
      worker=new Worker(require.resolve('./advanced-pdf-worker.cjs'), {workerData:{bytes:Uint8Array.from(bytes),expected},stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:192,maxYoungGenerationSizeMb:32}});
      worker.stdout.resume();worker.stderr.resume();
      const timer=setTimeout(()=>{worker.terminate();reject(Error('PDF extraction exceeded time budget.'));},20000);
      worker.once('message',result=>{clearTimeout(timer);resolve(result)});
      worker.once('error',()=>{clearTimeout(timer);reject(Error('PDF text extraction failed.'));});
      worker.once('exit',()=>{clearTimeout(timer);reject(Error('PDF text extraction ended without result.'));});
    });
    if(typeof extracted!=='boolean')throw Error('PDF text extraction failed.');
    if(!extracted) assert.fail('PDF text differs from reviewed assertion.');
  } finally { if(worker) await worker.terminate(); }
}
function decodePng(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 16*1024*1024 || bytes.length<33 || bytes.toString('hex',0,8)!=='89504e470d0a1a0a' || bytes.toString('ascii',12,16)!=='IHDR') throw Error('Expected bounded PNG screenshot.');
  const width=bytes.readUInt32BE(16), height=bytes.readUInt32BE(20);
  if(!width || !height || width*height>MAX_PIXELS) throw Error('Visual comparison pixel limit exceeded.');
  try { return PNG.sync.read(bytes,{checkCRC:true}); } catch { throw Error('Invalid visual PNG.'); }
}
function assertStablePixels(first,second){
 const a=decodePng(first),b=decodePng(second);
 if(a.width!==b.width||a.height!==b.height||!a.data.equals(b.data))throw Error('Visual target did not remain stable across native captures.');
}
function comparePng(actualBytes, baselineBytes, tolerance) {
  const actual=decodePng(actualBytes), baseline=decodePng(boundedBytes(baselineBytes));
  if (actual.width!==baseline.width || actual.height!==baseline.height) throw Error('Visual dimensions differ from reviewed baseline.');
  const pixels=actual.width*actual.height, diff=new PNG({width:actual.width,height:actual.height});
  let changed=0;
  for(let i=0;i<actual.data.length;i+=4){
    let mismatch=false;
    for(let c=0;c<4;c++){if(Math.abs(actual.data[i+c]-baseline.data[i+c])>tolerance)mismatch=true;}
    if(mismatch){changed++;diff.data.set([255,0,0,255],i);}
    else diff.data.set([0,0,0,255],i);
  }
  return {metrics:{width:actual.width,height:actual.height,pixels,changed,actualHash:hash(actualBytes),baselineHash:hash(baselineBytes)},diff:PNG.sync.write(diff)};
}
function assertVisual(metrics, max) {
  if(!metrics || !Number.isSafeInteger(metrics.pixels) || metrics.pixels<1 || metrics.changed<0 || metrics.changed>metrics.pixels) throw Error('Visual comparison metrics unavailable.');
  if(metrics.changed/metrics.pixels>max) assert.fail('Visual differences exceeded reviewed ratio.');
}
function accessibilityMetrics(results) {
  const summarize=arr=>{
    if(!Array.isArray(arr) || arr.length>1000)throw Error('Invalid accessibility result.');
    return arr.map(rule=>{
      if(typeof rule.id !== 'string'||!/^[a-z0-9-]{1,100}$/.test(rule.id)||!Array.isArray(rule.nodes)||rule.nodes.length>10000)throw Error('Invalid accessibility rule result.');
      return {id:rule.id,count:rule.nodes.length};
    });
  };
  const violations=summarize(results.violations), incomplete=summarize(results.incomplete);
  if(!Array.isArray(results.passes)||!Array.isArray(results.inapplicable))throw Error('Incomplete accessibility audit.');
  if(!violations.length&&!incomplete.length&&!results.passes.length)throw Error('No applicable accessibility rules in reviewed scope.');
  return {violations,incomplete,violationCount:violations.reduce((n,x)=>n+x.count,0),incompleteCount:incomplete.reduce((n,x)=>n+x.count,0),passRules:results.passes.length};
}
function assertAccessibility(metrics,maxViolations,maxIncomplete) {
  if(!metrics || !Number.isSafeInteger(metrics.violationCount)|| !Number.isSafeInteger(metrics.incompleteCount))throw Error('Accessibility audit metrics unavailable.');
  if(metrics.violationCount>maxViolations||metrics.incompleteCount>maxIncomplete)assert.fail('Accessibility violations or incomplete checks exceeded reviewed limits.');
}
module.exports={assertJson,assertCsv,assertPdf,assertStablePixels,comparePng,assertVisual,accessibilityMetrics,assertAccessibility};
`
export const advancedPdfWorker = String.raw`'use strict';
const {workerData,parentPort}=require('node:worker_threads');
(async()=>{
  let task, doc, result=null;
  try {
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const path=require('node:path');
    const fonts=path.join(path.dirname(require.resolve('pdfjs-dist/package.json')),'standard_fonts')+path.sep;
    task=getDocument({data:new Uint8Array(workerData.bytes),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,stopAtErrors:true,disableRange:true,disableStream:true,disableAutoFetch:true,useWorkerFetch:false,standardFontDataUrl:fonts,verbosity:0});
    doc=await task.promise;
    if(doc.numPages<1||doc.numPages>20)throw Error('PDF page bounds exceeded.');
    const pages=[]; let chars=0;
    for(let i=1;i<=doc.numPages;i++){
      const page=await doc.getPage(i), content=await page.getTextContent();
      const text=content.items.map(x=>'str' in x?x.str:'').join(' ');
      chars+=text.length;if(chars>100000)throw Error('PDF character limit exceeded.'); pages.push(text);page.cleanup();
    }
    result=pages.join('\n').includes(workerData.expected);
  } catch {result=null;}
  finally {try{if(task)await task.destroy();}catch{result=null;} parentPort.postMessage(result);}
})();
`
