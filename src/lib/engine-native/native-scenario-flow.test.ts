import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { sealNativeArtifact, nativeArtifactFiles, nativeArtifactJson } from './artifact'
import { parsePlaywrightNativeResult } from './playwright-result'
import { parseSeleniumNativeResult } from './selenium-result'
import { prepareNativeFlow, type FlowNode, type NativeScenarioFlow } from './native-scenario-flow'
import { verifyNativeFlowEvidence } from './native-flow-result'

const exec = promisify(execFile)
function action(stepId: string, operationId: string, inputs: PlaywrightArtifactStep['inputs']): PlaywrightArtifactStep {
  return {
    stepId,
    operationId,
    inputs,
    version: '1',
    action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
  }
}
const steps = [
  action('open', 'browser.navigation.goto', { url: '/' }),
  action('mode', 'browser.store.store.element.text', { elementName: '#mode', variableName: 'mode' }),
  action('a', 'browser.assertions.text', { target: '#main', text: 'A' }),
  action('b', 'browser.assertions.text', { target: '#main', text: 'B' }),
  action('click', 'browser.mouse.click', { target: '#increment' }),
  action('count', 'browser.assertions.text', { target: '#counter', text: '2' }),
  action('fill', 'browser.forms.fill', { target: '#field', value: 'placeholder' }),
  action('check', 'browser.assertions.value', { target: '#field', value: 'placeholder' }),
  action('clean', 'browser.navigation.goto', { url: '/cleanup' }),
]
const n = (id: string, stepId: string): FlowNode => ({ kind: 'action', id, stepId })
const flow: NativeScenarioFlow = {
  version: 1,
  setup: [n('open', 'open'), n('mode', 'mode')],
  body: [
    {
      kind: 'group',
      id: 'outcome',
      name: 'Choose actual fixture branch',
      children: [
        {
          kind: 'if',
          id: 'choose',
          condition: {
            kind: 'equal',
            left: { kind: 'reference', name: 'mode', source: 'stored', type: 'string' },
            right: { kind: 'literal', value: 'A' },
          },
          then: [n('caseA', 'a')],
          else: [n('caseB', 'b')],
        },
      ],
    },
    { kind: 'repeat', id: 'repeated', count: 2, children: [n('increment', 'click')] },
    n('assertCount', 'count'),
    {
      kind: 'parameters',
      id: 'params',
      rows: [
        { id: 'first', values: { payload: '{"name":"First"}', expected: 'First' } },
        { id: 'second', values: { payload: '{"name":"Second"}', expected: 'Second' } },
      ],
      children: [
        {
          kind: 'action',
          id: 'fillParam',
          stepId: 'fill',
          inputs: {
            value: {
              kind: 'jsonPointer',
              value: { kind: 'reference', source: 'binding', name: 'payload', type: 'string' },
              pointer: '/name',
              type: 'string',
            },
          },
        },
        {
          kind: 'action',
          id: 'assertParam',
          stepId: 'check',
          inputs: { value: { kind: 'reference', source: 'binding', name: 'expected', type: 'string' } },
        },
      ],
    },
    {
      kind: 'foreach',
      id: 'foreach',
      binding: 'label',
      values: ['X', 'Y'],
      children: [
        {
          kind: 'action',
          id: 'fillLabel',
          stepId: 'fill',
          inputs: {
            value: {
              kind: 'concat',
              left: { kind: 'literal', value: 'Label-' },
              right: { kind: 'reference', source: 'binding', name: 'label', type: 'string' },
            },
          },
        },
        {
          kind: 'action',
          id: 'checkLabel',
          stepId: 'check',
          inputs: {
            value: {
              kind: 'concat',
              left: { kind: 'literal', value: 'Label-' },
              right: { kind: 'reference', source: 'binding', name: 'label', type: 'string' },
            },
          },
        },
      ],
    },
    {
      kind: 'group',
      id: 'typedTransforms',
      name: 'Typed transformations',
      children: [
        {
          kind: 'action',
          id: 'regexFill',
          stepId: 'fill',
          inputs: {
            value: {
              kind: 'regexExtract',
              value: { kind: 'literal', value: 'Order ORD-9876 complete' },
              pattern: 'ORD-[0-9]{4}',
              ignoreCase: false,
            },
          },
        },
        {
          kind: 'action',
          id: 'regexAssert',
          stepId: 'check',
          inputs: { value: { kind: 'literal', value: 'ORD-9876' } },
        },
        {
          kind: 'action',
          id: 'dateFill',
          stepId: 'fill',
          inputs: {
            value: {
              kind: 'formatDate',
              value: {
                kind: 'add',
                left: { kind: 'dateEpoch', value: { kind: 'literal', value: '2027-01-01' } },
                right: { kind: 'literal', value: 86400000 },
              },
            },
          },
        },
        {
          kind: 'action',
          id: 'dateAssert',
          stepId: 'check',
          inputs: { value: { kind: 'literal', value: '2027-01-02' } },
        },
      ],
    },
  ],
  teardown: [n('cleanup', 'clean')],
}
const spec = { caseId: 'case-flow', scenarioRevisionId: 'rev-flow', title: 'Native typed scenario flow', steps, flow }
const prepared = prepareNativeFlow(spec)
const expectedCases = [{ caseId: spec.caseId, stepIds: prepared.steps.map(s => s.stepId), flow: prepared.evidence! }]
const firstBranch = prepared.evidence!.branches[0].id
describe('native scenario flow preparation and retained identity', () => {
  it('bounds repeats and parameters, pins occurrence identity, maps both native engines, compiles ordinary JavaScript', async () => {
    expect(prepared.steps).toHaveLength(20)
    expect(new Set(prepared.steps.map(s => s.stepId)).size).toBe(prepared.steps.length)
    expect(prepareNativeFlow(spec).evidence).toEqual(prepared.evidence)
    for (const engine of ['playwright', 'selenium'] as const) {
      const plan = { cases: [spec], changesData: true }
      const native = engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan)
      const retained = sealNativeArtifact({ projectId: 'fixture-project', engine, plan, generated: native })
      expect(retained.artifact.stepMappings.map(m => m.stepId)).toEqual(expectedCases[0].stepIds)
      expect(retained.artifact.cases[0].flow).toEqual(prepared.evidence)
      const source = native.files.find(f => f.path.startsWith('tests/'))!.source
      expect(source).toContain('if (flowArm === "then")')
      expect(source).toContain('finally')
      expect(source).toContain('Choose actual fixture branch')
      expect(source).toContain('flowPointer(')
      expect(source).not.toMatch(/eval\(|new Function|JSON\.parse\(process\.env.*FLOW/)
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-flow-syntax-'))
      try {
        await writeFile(path.join(root, 'case.cjs'), source)
        await exec(process.execPath, ['--check', path.join(root, 'case.cjs')])
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  })
  it('enforces JSON array indices and four-digit UTC dates in both emitted helpers', async () => {
    const plan = { cases: [spec], changesData: true }
    for (const native of [preparePlaywrightArtifact(plan), prepareSeleniumArtifact(plan)]) {
      const source = native.files.find(f => f.path.startsWith('tests/'))!.source
      const helpers = source.split('\n').filter(line => /^\s*const flow(Input|String|Pointer|DateText)=/.test(line))
      expect(helpers).toHaveLength(4)
      const assertions = `
        const assert = require('node:assert/strict')
        assert.equal(flowPointer('["ok"]','/0','string'), 'ok')
        assert.equal(flowPointer('{"length":2}','/length','number'), 2)
        assert.throws(() => flowPointer('["ok"]','/length','number'), /path unavailable/)
        assert.equal(flowDateText(253402300799999), '9999-12-31')
        assert.equal(flowDateText(-62167219200000), '0000-01-01')
        assert.throws(() => flowDateText(253402300800000), /four-digit/)
        assert.throws(() => flowDateText(-62167219200001), /four-digit/)
      `
      await exec(process.execPath, ['-e', helpers.join('\n') + assertions])
    }
  })
  it('rejects nonexistent template, unbounded repeat, unknown/stale data, dangerous or sensitive typed inputs', () => {
    const clone = () => structuredClone(spec)
    const unknown = clone()
    unknown.flow.body[0] = { kind: 'action', id: 'missing', stepId: 'missing' }
    expect(() => prepareNativeFlow(unknown)).toThrow()
    const unbounded = clone()
    ;(unbounded.flow.body[1] as Extract<FlowNode, { kind: 'repeat' }>).count = 100
    expect(() => prepareNativeFlow(unbounded)).toThrow()
    const unassigned = clone()
    const branch = (unassigned.flow.body[0] as Extract<FlowNode, { kind: 'group' }>).children[0] as Extract<
      FlowNode,
      { kind: 'if' }
    >
    branch.condition = {
      kind: 'equal',
      left: { kind: 'reference', source: 'stored', name: 'doesNotExist', type: 'string' },
      right: { kind: 'literal', value: 'A' },
    }
    expect(() => prepareNativeFlow(unassigned)).toThrow(/definitely assigned/)
    const observed = clone()
    const params = observed.flow.body[3] as Extract<FlowNode, { kind: 'parameters' }>
    ;(params.children[0] as Extract<FlowNode, { kind: 'action' }>).inputs = {
      value: { kind: 'reference', source: 'stored', name: 'mode', type: 'string' },
    }
    expect(() => prepareNativeFlow(observed)).toThrow(/non-sensitive synthetic/)
    const blocked = clone()
    ;(blocked.flow.body[3] as Extract<FlowNode, { kind: 'parameters' }>).children[0] = {
      kind: 'action',
      id: 'fillParam',
      stepId: 'fill',
      inputs: { target: { kind: 'literal', value: '#other' } },
    }
    expect(() => prepareNativeFlow(blocked)).toThrow(/not qualified/)
  })
  it('precompiles a bounded observed list into explicit occurrence guards and rejects mutation or unknown lists', () => {
    const list = {
      caseId: 'typed-list',
      steps: [
        steps[0],
        action('get', 'api.request.get', { path: '/items', responseName: 'response' }),
        action('extract', 'api.response.extract.json', {
          responseName: 'response',
          pointer: '/names',
          outputName: 'names',
          outputType: 'string[]',
        }),
        steps[2],
      ],
      flow: {
        version: 1,
        setup: [n('open', 'open'), n('get', 'get'), n('extract', 'extract')],
        body: [
          {
            kind: 'foreachStored',
            id: 'items',
            source: 'names',
            binding: 'name',
            maxItems: 3,
            children: [
              {
                kind: 'action',
                id: 'check',
                stepId: 'a',
                inputs: { text: { kind: 'reference', source: 'binding', name: 'name', type: 'string' } },
              },
            ],
          },
        ],
        teardown: [],
      } as NativeScenarioFlow,
    }
    const actual = prepareNativeFlow(list)
    expect(actual.steps).toHaveLength(6)
    expect(actual.evidence!.branches).toHaveLength(3)
    expect(actual.redactedInputSteps.size).toBe(3)
    expect(new Set(actual.steps.map(s => s.stepId)).size).toBe(6)
    const change = structuredClone(list)
    const loop = change.flow.body[0] as Extract<FlowNode, { kind: 'foreachStored' }>
    loop.children.push(n('overwrite', 'extract'))
    expect(() => prepareNativeFlow(change)).toThrow(/cannot mutate/)
    loop.children.pop()
    loop.source = 'unknown'
    expect(() => prepareNativeFlow(change)).toThrow(/definitely assigned/)
    loop.source = 'names'
    loop.maxItems = 100
    expect(() => prepareNativeFlow(change)).toThrow()
  })
  it('preserves visual grouping without reordering historical flat actions', () => {
    for (const engine of ['playwright', 'selenium'] as const) {
      const maker = engine === 'playwright' ? preparePlaywrightArtifact : prepareSeleniumArtifact
      const flat = { caseId: 'flat', scenarioRevisionId: 'rev-flat', title: 'Flat grouping', steps: steps.slice(0, 4) }
      const bare = maker({ cases: [flat] })
      const grouped = maker({
        cases: [{ ...flat, visualGroups: [{ id: 'group', name: 'Observed checkout', stepIds: ['mode', 'a', 'b'] }] }],
      })
      expect(grouped.stepMappings).toEqual(bare.stepMappings)
      expect(grouped.files.find(f => f.path.startsWith('tests/'))!.source).toContain('Visual group "Observed checkout"')
      expect(bare.files.find(f => f.path.startsWith('tests/'))!.source).not.toContain('Visual group')
    }
  })
  it('retains the parent when the first nested condition fails and rejects decisions after a failed Action', () => {
    const nested: NativeScenarioFlow = {
      version: 1,
      setup: [n('start', 'open')],
      body: [
        {
          kind: 'if',
          id: 'parent',
          condition: { kind: 'literal', value: true },
          then: [
            {
              kind: 'if',
              id: 'child',
              condition: {
                kind: 'equal',
                left: { kind: 'divide', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 0 } },
                right: { kind: 'literal', value: 1 },
              },
              then: [n('innerA', 'a')],
              else: [n('innerB', 'b')],
            },
          ],
          else: [n('outerB', 'b')],
        },
      ],
      teardown: [n('cleanup', 'clean')],
    }
    const evidence = prepareNativeFlow({
      ...spec,
      steps: steps.filter(s => ['open', 'a', 'b', 'clean'].includes(s.stepId)),
      flow: nested,
    }).evidence!
    const expectedStepIds = evidence.steps.map(s => s.stepId)
    const [open, a, b, outer, cleanup] = expectedStepIds
    const [parent, child] = evidence.branches
    expect(parent.at).toBe(child.at)
    const decisions = [
      { id: parent.id, arm: 'then' },
      { id: child.id, arm: 'error' },
    ]
    const payload = {
      flow: evidence,
      expectedStepIds,
      outcome: 'failed' as const,
      decisions,
      observed: [
        { stepId: open, failed: false },
        { stepId: cleanup, failed: false },
      ],
      skips: [
        { stepId: a, reason: 'blocked' },
        { stepId: b, reason: 'blocked' },
        { stepId: outer, reason: 'branch' },
      ],
    }
    expect(verifyNativeFlowEvidence(payload)).toMatchObject({ complete: true, hasBlocked: true, cleanupFailed: false })
    expect(() => verifyNativeFlowEvidence({ ...payload, decisions: decisions.toReversed() })).toThrow(/unordered/)
    expect(() =>
      verifyNativeFlowEvidence({ ...payload, skips: payload.skips.map(s => ({ ...s, reason: 'blocked' })) }),
    ).toThrow(/fabricated/)
    const failedOpen = {
      ...payload,
      observed: [{ stepId: open, failed: true }, payload.observed[1]],
      skips: payload.skips.map(s => ({ ...s, reason: 'blocked' })),
    }
    expect(verifyNativeFlowEvidence({ ...failedOpen, decisions: [] })).toMatchObject({
      complete: true,
      hasBlocked: true,
    })
    expect(() => verifyNativeFlowEvidence({ ...failedOpen, decisions: [{ id: parent.id, arm: 'error' }] })).toThrow(
      /blocked branch/,
    )
  })
  it('rejects fabricated branch receipts, inactive execution, missing and blocked passing occurrences', () => {
    const steps = prepared.evidence!.steps
    const inactive = steps.find(s => s.templateStepId === 'b')!.stepId
    const observed = steps.filter(s => s.stepId !== inactive).map(s => ({ stepId: s.stepId, failed: false }))
    const payload = {
      expectedStepIds: expectedCases[0].stepIds,
      flow: prepared.evidence,
      observed,
      skips: [{ stepId: inactive, reason: 'branch' }],
      decisions: [{ id: firstBranch, arm: 'then' }],
      outcome: 'passed' as const,
    }
    expect(verifyNativeFlowEvidence(payload)?.complete).toBe(true)
    expect(() => verifyNativeFlowEvidence({ ...payload, flow: undefined })).toThrow(/unexpected flow/)
    expect(() => verifyNativeFlowEvidence({ ...payload, skips: [] })).toThrow(/missing/)
    expect(() => verifyNativeFlowEvidence({ ...payload, decisions: [{ id: firstBranch, arm: 'else' }] })).toThrow()
    expect(() => verifyNativeFlowEvidence({ ...payload, skips: [{ stepId: inactive, reason: 'blocked' }] })).toThrow()
    expect(() =>
      verifyNativeFlowEvidence({
        ...payload,
        observed: [...observed.slice(0, 3), { stepId: inactive, failed: false }, ...observed.slice(3)],
      }),
    ).toThrow()
  })
})
const requiredPhysical = process.env.APPRAISE_NATIVE_FLOW_BROWSER_PROOF === '1'
describe.skipIf(!requiredPhysical)('real native browser flow, retained source and cleanup', () => {
  it.each(['playwright', 'selenium'] as const)(
    'executes both branches, repeated data and cleanup on failed %s with identical source',
    async engine => {
      if (engine === 'selenium' && (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH))
        throw Error('Explicit matching native Chrome/ChromeDriver required.')
      const plan = { cases: [spec], changesData: true }
      const native = engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan)
      const retained = sealNativeArtifact({ projectId: 'fixture-project', engine, plan, generated: native })
      const source = nativeArtifactFiles({
        projectId: 'fixture-project',
        engine,
        artifactHash: retained.artifactHash,
        artifactJson: nativeArtifactJson(retained),
      })
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-flow-'))
      let mode = 'A',
        mismatch = false,
        cleanup = 0
      const server = createServer((request, response) => {
        if (request.url === '/cleanup') {
          cleanup++
          return response.end('ok')
        }
        if (request.url === '/favicon.ico') {
          response.statusCode = 204
          return response.end()
        }
        response.setHeader('Content-Type', 'text/html')
        response.end(
          '<!doctype html><title>Native flow</title><p id="mode">' +
            mode +
            '</p><p id="main">' +
            (mismatch ? 'wrong' : mode) +
            '</p><p id="counter">0</p><button id="increment" onclick="let c=document.getElementById(\'counter\');c.textContent=String(Number(c.textContent)+1)">Increment</button><input id="field"><button id="cleanup" onclick="fetch(\'/cleanup\')">Cleanup</button>',
        )
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('No fixture address.')
        const env = {
          ...process.env,
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
          APPRAISE_ALLOW_CHANGES: 'true',
        }
        for (const [folder, runs] of [
          [
            'retained',
            [
              ['A', false],
              ['B', false],
              ['A', true],
            ],
          ],
          ['exported', [['B', false]]],
        ] as const) {
          const cwd = path.join(root, folder)
          for (const file of source) {
            const target = path.join(cwd, file.path)
            await mkdir(path.dirname(target), { recursive: true })
            await writeFile(target, file.bytes)
          }
          await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
          for (const [wanted, bad] of runs) {
            mode = wanted
            mismatch = bad
            const prior = cleanup
            const result = await exec('npm', ['test', '--silent'], {
              cwd,
              env,
              timeout: 120000,
              maxBuffer: 8 * 1024 * 1024,
            }).then(
              r => ({ code: 0, stdout: r.stdout }),
              e => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
            )
            const reportText =
              engine === 'playwright'
                ? await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
                : result.stdout
            let parsed
            try {
              parsed =
                engine === 'playwright'
                  ? parsePlaywrightNativeResult({ reportText, exitCode: result.code, expectedCases })
                  : parseSeleniumNativeResult({ reportText, exitCode: result.code, expectedCases })
            } catch (error) {
              throw Error(
                'Native flow parser failed ' +
                  engine +
                  ': ' +
                  String(error) +
                  '\n' +
                  String(result.stdout).slice(-6000) +
                  '\n' +
                  reportText.slice(-6000),
              )
            }
            expect(parsed.cases[0].status).toBe(bad ? 'failed' : 'passed')
            const evidence = prepared.evidence!.steps
            const verdict = (s: string) =>
              parsed.cases[0].steps
                .filter(x => evidence.find(e => e.stepId === x.stepId)?.templateStepId === s)
                .map(x => x.status)
            expect(verdict(wanted === 'A' ? 'b' : 'a')).toEqual(['skipped'])
            expect(verdict(wanted === 'A' ? 'a' : 'b')).toEqual([bad ? 'failed' : 'passed'])
            expect(verdict('click')).toEqual(bad ? ['skipped', 'skipped'] : ['passed', 'passed'])
            expect(verdict('clean')).toEqual(['passed'])
            expect(cleanup).toBe(prior + 1)
            for (const file of source) expect(await readFile(path.join(cwd, file.path))).toEqual(file.bytes)
          }
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    240000,
  )
})

const catalogueSteps = [
  action('openCatalogue', 'browser.navigation.goto', { url: '/' }),
  action('item', 'browser.forms.fill', { target: '#item', value: 'placeholder' }),
  action('availability', 'browser.store.store.element.text', {
    elementName: '#availability',
    variableName: 'availability',
  }),
  action('available', 'browser.assertions.text', { target: '#display', text: 'Available' }),
  action('unavailable', 'browser.assertions.text', { target: '#display', text: 'Unavailable' }),
  action('screenshot', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'loopShot' }),
  action('cleanupCatalogue', 'browser.navigation.goto', { url: '/cleanup' }),
]
const catalogueFlow: NativeScenarioFlow = {
  version: 1,
  setup: [n('openCatalogue', 'openCatalogue')],
  body: [
    {
      kind: 'foreach',
      id: 'catalogueItems',
      binding: 'sku',
      values: ['sku-1', 'sku-2'],
      children: [
        {
          kind: 'action',
          id: 'selectItem',
          stepId: 'item',
          inputs: { value: { kind: 'reference', name: 'sku', source: 'binding', type: 'string' } },
        },
        n('readAvailability', 'availability'),
        {
          kind: 'if',
          id: 'stockBranch',
          condition: {
            kind: 'equal',
            left: { kind: 'reference', source: 'stored', name: 'availability', type: 'string' },
            right: { kind: 'literal', value: 'Available' },
          },
          then: [n('available', 'available')],
          else: [n('unavailable', 'unavailable')],
        },
        n('capture', 'screenshot'),
      ],
    },
  ],
  teardown: [n('cleanupCatalogue', 'cleanupCatalogue')],
}
describe.skipIf(!requiredPhysical)('occurrence-specific screenshot custody', () => {
  it.each(['playwright', 'selenium'] as const)(
    'reverses catalogue branch outcomes with two distinct screenshots and retains first evidence on failed second %s iteration',
    async engine => {
      if (engine === 'selenium' && (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH))
        throw Error('Required matching WebDriver unavailable.')
      const { createHash } = await import('node:crypto')
      const { parsePlaywrightNativeArtifactEvidence } = await import('./playwright-result')
      const { parseSeleniumNativeArtifactEvidence } = await import('./selenium-result')
      const { expectedNativeArtifactSteps, validateNativeArtifactManifest } =
        await import('@/services/engine-native/native-artifact-custody')
      const plan = {
        changesData: true,
        cases: [
          {
            caseId: 'catalogue',
            scenarioRevisionId: 'catalogue-v1',
            title: 'Owned catalogue flow',
            steps: catalogueSteps,
            flow: catalogueFlow,
          },
        ],
      }
      const generated = engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan)
      const retained = sealNativeArtifact({ projectId: 'catalogue-fixture', engine, plan, generated })
      const flow = retained.artifact.cases[0].flow!
      const expectedCases = [{ caseId: 'catalogue', stepIds: flow.steps.map(s => s.stepId), flow }]
      const expectedArtifactSteps = expectedNativeArtifactSteps(retained)
      expect(expectedArtifactSteps).toHaveLength(2)
      const ids = new Set(expectedArtifactSteps.map(s => s.stepId))
      expect(ids.size).toBe(2)
      const root = await mkdtemp(path.join(tmpdir(), 'native-flow-catalogue-'))
      let reverse = false,
        mismatch = false,
        items: string[] = [],
        cleanup = 0
      const server = createServer((request, response) => {
        if (request.url === '/cleanup') {
          cleanup++
          return response.end('<!doctype html><title>Cleaned</title>')
        }
        if (request.url?.startsWith('/item/')) {
          items.push(request.url.slice('/item/'.length))
          return response.end('ok')
        }
        if (request.url === '/favicon.ico') {
          response.statusCode = 204
          return response.end()
        }
        response.setHeader('Content-Type', 'text/html')
        response.end(`<!doctype html><title>Catalogue</title><input id="item"><p id="availability"></p><h1 id="display"></h1>
    <script>let current=''; document.getElementById('item').addEventListener('input',e=>{
     const sku=e.target.value;if(!['sku-1','sku-2'].includes(sku)||current===sku)return;current=sku;
     const status=(sku==='sku-1')!==${reverse}?'Available':'Unavailable';
     document.getElementById('availability').textContent=status;document.getElementById('display').textContent=(sku==='sku-2'&&${mismatch})?'Broken':status;
     fetch('/item/'+sku);
    })</script>`)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('No catalogue fixture.')
        const env = {
          ...process.env,
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
          APPRAISE_ALLOW_CHANGES: 'true',
        }
        const source = nativeArtifactFiles({
          projectId: 'catalogue-fixture',
          engine,
          artifactHash: retained.artifactHash,
          artifactJson: nativeArtifactJson(retained),
        })
        for (const file of source) {
          const target = path.join(root, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.bytes)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 120000 })
        for (const [flipped, bad] of [
          [false, false],
          [true, false],
          [false, true],
        ] as const) {
          reverse = flipped
          mismatch = bad
          items = []
          const prior = cleanup
          const run = await exec('npm', ['test', '--silent'], {
            cwd: root,
            env,
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ code: 0, stdout: r.stdout }),
            e => ({ code: e.code, stdout: e.stdout }),
          )
          const reportText =
            engine === 'playwright' ? await readFile(path.join(root, 'test-results/report.json'), 'utf8') : run.stdout
          const input = { reportText, exitCode: run.code, expectedCases, expectedArtifactSteps }
          const result = engine === 'playwright' ? parsePlaywrightNativeResult(input) : parseSeleniumNativeResult(input)
          const receipts = (
            engine === 'playwright'
              ? parsePlaywrightNativeArtifactEvidence(input).cases
              : parseSeleniumNativeArtifactEvidence(input)
          ).flatMap(c => c.artifacts)
          const verified = validateNativeArtifactManifest(retained, result, receipts)
          expect(result.cases[0].status).toBe(bad ? 'failed' : 'passed')
          expect(verified).toHaveLength(bad ? 1 : 2)
          expect(new Set(verified.map(r => r.artifactId)).size).toBe(verified.length)
          expect(new Set(verified.map(r => r.relativePath)).size).toBe(verified.length)
          if (!bad) expect(new Set(verified.map(r => r.sha256)).size).toBe(2)
          for (const receipt of verified) {
            expect(ids.has(receipt.stepId)).toBe(true)
            const png = await readFile(path.join(root, receipt.relativePath))
            expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
            expect('sha256:' + createHash('sha256').update(png).digest('hex')).toBe(receipt.sha256)
          }
          const statuses = result.cases[0].steps
          const byTemplate = (id: string) =>
            statuses
              .filter(s => flow.steps.find(x => x.stepId === s.stepId)?.templateStepId === id)
              .map(s => [s.status, s.skipReason ?? null])
          expect(byTemplate('available')).toEqual(
            flipped
              ? [
                  ['skipped', 'branch'],
                  ['passed', null],
                ]
              : [
                  ['passed', null],
                  ['skipped', 'branch'],
                ],
          )
          expect(byTemplate('unavailable')).toEqual(
            flipped
              ? [
                  ['passed', null],
                  ['skipped', 'branch'],
                ]
              : [
                  ['skipped', 'branch'],
                  [bad ? 'failed' : 'passed', null],
                ],
          )
          expect(byTemplate('screenshot')).toEqual([['passed', null], bad ? ['skipped', 'blocked'] : ['passed', null]])
          expect(byTemplate('cleanupCatalogue')).toEqual([['passed', null]])
          expect(cleanup).toBe(prior + 1)
          expect(items).toEqual(['sku-1', 'sku-2'])
          // Deleting a passing occurrence's receipt is not a screenshot pass.
          expect(() => validateNativeArtifactManifest(retained, result, verified.slice(1))).toThrow()
          for (const file of source) expect(await readFile(path.join(root, file.path))).toEqual(file.bytes)
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    240000,
  )
})
