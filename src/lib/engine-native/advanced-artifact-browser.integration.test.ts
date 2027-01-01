import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { parsePlaywrightNativeResult, parsePlaywrightNativeArtifactEvidence } from './playwright-result'
import { parseSeleniumNativeResult, parseSeleniumNativeArtifactEvidence } from './selenium-result'
import { advancedArtifactDescriptors } from './advanced-artifact-descriptors'
const exec = promisify(execFile)
const baseline = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAPklEQVR4AcXBAQEAIAyAME4GQxjC/rV8DLY5931CEpOYxCQmMYlJTGISk5jEJCYxiUlMYhKTmMQkJjGJSWwB4XoBp3i4kv8AAAAASUVORK5CYII=',
  'base64',
)
const hash = (bytes: Buffer | string) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const bindings = [{ name: 'baseline.png', sha256: hash(baseline), base64: baseline.toString('base64') }]
const baselineRef = 'fixture:baseline.png:' + bindings[0].sha256
const step = (id: string, operationId: string, inputs: Record<string, string | number | boolean>) => ({
  stepId: id,
  operationId,
  version: '1' as const,
  inputs,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
})
const open = (url: string) => step('open', 'browser.navigation.goto', { url })
const c = (caseId: string, steps: ReturnType<typeof step>[]) => ({
  caseId,
  scenarioRevisionId: 'rev-' + caseId,
  title: caseId,
  steps,
})
const visual = (changed: boolean) =>
  c(changed ? 'visual-bad' : 'visual-good', [
    open(changed ? '/visual-bad' : '/visual-good'),
    step('viewport', 'browser.viewport.set', { width: 800, height: 600 }),
    step('capture', 'browser.visual.capture.stable', {
      elementName: '#picture',
      variableName: 'actual',
      viewportWidth: 800,
      viewportHeight: 600,
      settleMs: 200,
    }),
    step('compare', 'browser.visual.compare.baseline', {
      variableName: 'actual',
      baselineRef,
      comparisonVariable: 'metrics',
      diffVariable: 'diff',
      channelTolerance: 0,
    }),
    step('assert', 'browser.visual.assert.comparison', { comparisonVariable: 'metrics', maxDiffRatio: 0 }),
  ])
const a11y = (changed: boolean) =>
  c(changed ? 'a11y-bad' : 'a11y-good', [
    open(changed ? '/a11y-bad' : '/a11y-good'),
    step('scan', 'browser.accessibility.scan', { elementName: '#audit', scanVariable: 'audit' }),
    step('assert', 'browser.accessibility.assert.scan', {
      scanVariable: 'audit',
      maxViolations: 0,
      maxIncomplete: 1000,
    }),
  ])
const file = (kind: string, bad: boolean) => {
  const operation =
    kind === 'json'
      ? 'artifact.file.assert.json.equals'
      : kind === 'csv'
        ? 'artifact.file.assert.csv.cell'
        : 'artifact.file.assert.pdf.contains'
  const inputs: Record<string, string | number | boolean> =
    kind === 'json'
      ? { pointer: '/total', expectedJson: '42' }
      : kind === 'csv'
        ? { row: 0, column: 'total', expected: '42' }
        : { expected: 'Approved PDF fixture' }
  return c(kind + (bad ? '-bad' : '-good'), [
    open('/files'),
    step('download', 'browser.downloads.click.and.store.download', {
      elementName: '#' + kind + (bad ? '-bad' : '-good'),
      variableName: 'download',
    }),
    step('assert', operation, { variableName: 'download', ...inputs }),
  ])
}
const cases = [
  visual(false),
  visual(true),
  a11y(false),
  a11y(true),
  file('json', false),
  file('json', true),
  file('csv', false),
  file('csv', true),
  file('pdf', false),
  file('pdf', true),
]
function pdf(text: string) {
  const stream = 'BT /F1 12 Tf 50 700 Td (' + text + ') Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ]
  let source = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [i, obj] of objects.entries()) {
    offsets.push(source.length)
    source += i + 1 + ' 0 obj\n' + obj + '\nendobj\n'
  }
  const xref = source.length
  return Buffer.from(
    source +
      'xref\n0 6\n0000000000 65535 f \n' +
      offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
      'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
      xref +
      '\n%%EOF\n',
  )
}
it('prepares eight new direct Actions for both native engines, exact source and dependency lock, rejects missing fixture and loose metric pairs', () => {
  for (const prepare of [preparePlaywrightArtifact, prepareSeleniumArtifact]) {
    const artifact = prepare({ cases, changesData: true, fixtures: bindings })
    expect(artifact.stepMappings.filter(m => advancedArtifactDescriptors.some(d => d.id === m.action.id))).toHaveLength(
      16,
    )
    expect(artifact.files.some(f => f.path === 'advanced-artifact-runtime.cjs')).toBe(true)
    expect(artifact.files.filter(f => f.path === 'package-lock.json')[0].source).toContain('axe-core')
    expect(artifact.files.filter(f => f.path === 'native-fixtures.json')[0].source).toContain(bindings[0].sha256)
    expect(() => prepare({ cases, changesData: true })).toThrow()
    expect(() =>
      prepare({
        cases: [
          c('loose', [
            open('/'),
            step('scan', 'browser.accessibility.scan', { elementName: '#audit', scanVariable: 'a' }),
          ]),
        ],
      }),
    ).toThrow()
  }
  for (const d of advancedArtifactDescriptors)
    expect(d.inputs.every(input => Object.hasOwn(d.exampleInputs, input.name))).toBe(true)
})
for (const engine of ['playwright', 'selenium'] as const) {
  it.skipIf(process.env.APPRAISE_ADVANCED_ARTIFACT_BROWSER !== engine)(
    engine +
      ' physically runs reviewed screenshot comparisons, axe scans and downloaded file assertions with changed target, copies exact source into native CLI package',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'native-advanced-'))
      const server = createServer((req, res) => {
        const url = req.url ?? '/'
        if (url.startsWith('/download/')) {
          const kind = url.split('/')[2],
            bad = url.endsWith('-bad')
          const bytes =
            kind === 'json'
              ? Buffer.from(JSON.stringify({ total: bad ? 7 : 42 }))
              : kind === 'csv'
                ? Buffer.from('total\n' + (bad ? 7 : 42) + '\n')
                : pdf(bad ? 'Changed PDF fixture' : 'Approved PDF fixture')
          res
            .writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Disposition': 'attachment; filename="fixture.' + kind + '"',
              'Content-Length': bytes.length,
            })
            .end(bytes)
          return
        }
        res.setHeader('Content-Type', 'text/html')
        const links = ['json', 'csv', 'pdf']
          .flatMap(kind =>
            ['good', 'bad'].map(
              x =>
                '<a id="' + kind + '-' + x + '" href="/download/' + kind + '/' + x + '-' + x + '">' + kind + x + '</a>',
            ),
          )
          .join('')
        res.end(
          '<!doctype html><html lang="en"><head><title>Audit fixture</title><style>body{background:#fff;color:#000}#picture{width:32px;height:24px;background:' +
            (url === '/visual-bad' ? 'rgb(100,0,0)' : 'rgb(20,40,60)') +
            '}</style></head><body><main><div id="picture"></div><button id="audit" style="background:white;color:black;font:16px Arial;border:1px solid black">' +
            (url === '/a11y-bad' ? '' : 'Checkout') +
            '</button>' +
            links +
            '</main></body></html>',
        )
      })
      try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error('Missing owned target.')
        // Test two immutable packages because Selenium download custody uses a separate managed read-only boundary.
        for (const group of [cases.slice(0, 4), cases.slice(4)]) {
          const fixtures = group[0].caseId.startsWith('visual') ? bindings : undefined
          const artifact = (engine === 'playwright' ? preparePlaywrightArtifact : prepareSeleniumArtifact)({
            cases: group,
            fixtures,
            changesData: true,
          })
          const cwd = path.join(root, group[0].caseId)
          for (const f of artifact.files) {
            const file = path.join(cwd, f.path)
            await mkdir(path.dirname(file), { recursive: true })
            await writeFile(file, f.source)
          }
          await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
          const env = {
            ...process.env,
            APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
            APPRAISE_ALLOW_CHANGES: 'true',
            APPRAISE_NATIVE_POLICY: fixtures ? '' : '1',
          }
          const run = await exec('npm', ['test', '--silent'], {
            cwd,
            env,
            timeout: 180000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ ...r, code: 0 }),
            error => ({ stdout: String(error.stdout), stderr: String(error.stderr), code: error.code }),
          )
          expect(run.code, run.stdout + '\n' + run.stderr).toBe(1)
          const reportText =
            engine === 'playwright' ? await readFile(path.join(cwd, 'test-results/report.json'), 'utf8') : run.stdout
          const expectedCases = group.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }))
          const expectedAdvancedMetricSteps = group.flatMap(c =>
            c.steps.flatMap(s =>
              s.stepId === 'compare' || s.stepId === 'scan'
                ? [
                    {
                      caseId: c.caseId,
                      stepId: s.stepId,
                      kind: s.stepId === 'compare' ? ('visual' as const) : ('accessibility' as const),
                    },
                  ]
                : [],
            ),
          )
          const parsed = (engine === 'playwright' ? parsePlaywrightNativeResult : parseSeleniumNativeResult)({
            reportText,
            exitCode: 1,
            expectedCases,
            expectedAdvancedMetricSteps,
          })
          expect(
            parsed.cases.map(c => c.status),
            JSON.stringify(parsed.cases),
          ).toEqual(group.map(c => (c.caseId.endsWith('-good') ? 'passed' : 'failed')))
          if (fixtures) {
            expect(parsed.cases[0].steps[3].advancedMetric).toMatchObject({
              kind: 'visual',
              metrics: { changed: 0, pixels: 768 },
            })
            expect(parsed.cases[1].steps[3].advancedMetric).toMatchObject({
              kind: 'visual',
              metrics: { changed: 768, pixels: 768 },
            })
            expect(parsed.cases[2].steps[1].advancedMetric).toMatchObject({
              kind: 'accessibility',
              metrics: { violationCount: 0 },
            })
            expect(parsed.cases[3].steps[1].advancedMetric).toMatchObject({
              kind: 'accessibility',
              metrics: { violations: expect.arrayContaining([{ id: 'button-name', count: 1 }]) },
            })
            const expectedArtifactSteps = group
              .slice(0, 2)
              .flatMap(c =>
                ['capture', 'compare'].map(stepId => ({ caseId: c.caseId, stepId, kind: 'screenshot' as const })),
              )
            const assets =
              engine === 'playwright'
                ? parsePlaywrightNativeArtifactEvidence({
                    reportText,
                    exitCode: 1,
                    expectedCases,
                    expectedArtifactSteps,
                  }).cases.flatMap(c => c.artifacts)
                : parseSeleniumNativeArtifactEvidence({
                    reportText,
                    exitCode: 1,
                    expectedCases,
                    expectedArtifactSteps,
                  }).flatMap(c => c.artifacts)
            expect(assets).toHaveLength(4)
            for (const item of assets) expect(hash(await readFile(path.join(cwd, item.relativePath)))).toBe(item.sha256)
          }
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
        }
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    600000,
  )
}
