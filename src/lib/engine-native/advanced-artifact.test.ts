import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { advancedArtifactFiles, mergeAdvancedArtifactLock, advancedMetricSchema } from './advanced-artifact-bundle'
import { assertAdvancedArtifactPairs, validateAdvancedArtifactInputs } from './advanced-artifact-contracts'
import playwrightLock from './playwright-package-lock.json'
import seleniumLock from './selenium-lock.json'
const exec = promisify(execFile)
it('validates typed references and requires exact scan/assert pairs before preparation', () => {
  expect(() =>
    validateAdvancedArtifactInputs('browser.visual.compare.baseline', {
      variableName: 'shot',
      baselineRef: '/tmp/path.png',
      comparisonVariable: 'metric',
      diffVariable: 'diff',
      channelTolerance: 0,
    }),
  ).toThrow()
  expect(() =>
    validateAdvancedArtifactInputs('browser.visual.compare.baseline', {
      variableName: 'shot',
      baselineRef: 'fixture:base.png:sha256:' + 'a'.repeat(64),
      comparisonVariable: 'metric',
      diffVariable: 'metric',
      channelTolerance: 0,
    }),
  ).toThrow()
  expect(() =>
    assertAdvancedArtifactPairs([
      { operationId: 'browser.accessibility.scan', inputs: { scanVariable: 'one' } },
      { operationId: 'browser.accessibility.assert.scan', inputs: { scanVariable: 'two' } },
    ]),
  ).toThrow()
  expect(() =>
    assertAdvancedArtifactPairs([
      { operationId: 'browser.accessibility.scan', inputs: { scanVariable: 'one' } },
      { operationId: 'browser.accessibility.assert.scan', inputs: { scanVariable: 'one' } },
    ]),
  ).not.toThrow()
  expect(
    advancedMetricSchema.safeParse({
      kind: 'visual',
      metrics: {
        width: 2,
        height: 2,
        pixels: 5,
        changed: 1,
        actualHash: 'sha256:' + 'a'.repeat(64),
        baselineHash: 'sha256:' + 'b'.repeat(64),
      },
    }).success,
  ).toBe(false)
})
it('merges exact dependency pins into both native engine lock trees', () => {
  for (const base of [playwrightLock, seleniumLock]) {
    const merged = mergeAdvancedArtifactLock(base)
    expect(merged.packages['node_modules/axe-core']).toMatchObject({ version: '4.14.1', dev: true })
    expect(merged.packages['node_modules/pdfjs-dist']).toMatchObject({ version: '6.5.438', dev: true })
    for (const [key, value] of Object.entries(base.packages)) if (key) expect(merged.packages[key]).toEqual(value)
  }
})
it.skipIf(process.env.APPRAISE_ADVANCED_ARTIFACT_PROOF !== '1')(
  'runs retained bounded parsers and visual comparison with actual installed pinned dependencies',
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'advanced-artifacts-'))
    try {
      const lock = mergeAdvancedArtifactLock(playwrightLock)
      for (const file of [
        ...advancedArtifactFiles,
        {
          path: 'package.json',
          source: JSON.stringify({
            name: lock.name,
            version: lock.version,
            private: true,
            dependencies: (lock.packages[''] as { dependencies?: Record<string, string> }).dependencies,
            devDependencies: (lock.packages[''] as { devDependencies?: Record<string, string> }).devDependencies,
          }),
        },
        { path: 'package-lock.json', source: JSON.stringify(lock) },
      ]) {
        await mkdir(path.dirname(path.join(dir, file.path)), { recursive: true })
        await writeFile(path.join(dir, file.path), file.source)
      }
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, timeout: 120000 })
      const proof = String.raw`const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const actions=require('./advanced-artifact-runtime.cjs');
function pdf(text){
  const stream='BT /F1 12 Tf 50 700 Td ('+text+') Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
  let source='%PDF-1.4\n',offsets=[];
  for(const [i,obj] of objects.entries()){offsets.push(source.length);source+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}
  const xref=source.length; source+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(source);
}
(async()=>{
 actions.assertJson(Buffer.from('{"order":{"total":42}}'),'/order/total','42');
 assert.throws(()=>actions.assertJson(Buffer.from('{"order":{"total":7}}'),'/order/total','42'),{code:'ERR_ASSERTION'});
 assert.throws(()=>actions.assertJson(Buffer.from('{}'),'/__proto__','null'),{code:'ERR_ASSERTION'});
 actions.assertCsv(Buffer.from('name,total\r\n"Brown, A",42\r\n'),0,'name','Brown, A');
 assert.throws(()=>actions.assertCsv(Buffer.from('name,total\r\nA,7'),0,'total','42'),{code:'ERR_ASSERTION'});
 await actions.assertPdf(pdf('Approved PDF fixture'),'Approved PDF fixture');
 await assert.rejects(actions.assertPdf(pdf('Changed PDF fixture'),'Approved PDF fixture'),{code:'ERR_ASSERTION'});
 const baseline=new PNG({width:2,height:2});baseline.data.fill(255);
 const actual=new PNG({width:2,height:2});actual.data.fill(255);actual.data[0]=0;
 const same=actions.comparePng(PNG.sync.write(baseline),PNG.sync.write(baseline),0);actions.assertVisual(same.metrics,0);
 const changed=actions.comparePng(PNG.sync.write(actual),PNG.sync.write(baseline),0);
 assert.equal(changed.metrics.changed,1); assert.throws(()=>actions.assertVisual(changed.metrics,0),{code:'ERR_ASSERTION'});
 assert.deepEqual([...PNG.sync.read(changed.diff).data.subarray(0,4)],[255,0,0,255]);
})().catch(e=>{console.error(e);process.exitCode=1});
`
      await writeFile(path.join(dir, 'proof.cjs'), proof)
      await exec(process.execPath, ['proof.cjs'], { cwd: dir, timeout: 60000 })
      for (const file of advancedArtifactFiles)
        expect(
          createHash('sha256')
            .update(await import('node:fs/promises').then(fs => fs.readFile(path.join(dir, file.path))))
            .digest('hex'),
        ).toBe(createHash('sha256').update(file.source).digest('hex'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
  180000,
)
