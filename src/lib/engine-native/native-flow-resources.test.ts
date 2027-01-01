import { describe, expect, it } from 'vitest'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { nativeAdvancedActionSourceDescriptors } from './native-action-catalog'
import {
  NativeFlowResourceStore,
  nativeFlowResourceFields,
  nativeFlowResourceContract,
  writesNativeFlowValue,
} from './native-flow-resources'
import { prepareNativeFlow, type FlowNode, type NativeScenarioFlow } from './native-scenario-flow'

const action = (operationId: string, inputs: Record<string, unknown> = {}) => ({ operationId, inputs })
const get = (responseName = 'items') => action('api.request.get', { path: '/items', responseName })
const status = (responseName = 'items') => action('api.response.assert.status', { responseName, expected: 200 })
const extract = (responseName = 'items', outputName = 'names') =>
  action('api.response.extract.json', { responseName, outputName, outputType: 'string[]', pointer: '/names' })
const screenshot = (variableName = 'shot') =>
  action('browser.data.diagnostics.capture.page.screenshot', { variableName })
const stable = (variableName = 'shot') =>
  action('browser.visual.capture.stable', { variableName, elementName: '#item' })
const compare = (variableName = 'shot', comparisonVariable = 'comp', diffVariable = 'diff') =>
  action('browser.visual.compare.baseline', { variableName, comparisonVariable, diffVariable })
const visualAssert = (comparisonVariable = 'comp') => action('browser.visual.assert.comparison', { comparisonVariable })
const scan = (scanVariable = 'scan') => action('browser.accessibility.scan', { scanVariable })
const axeAssert = (scanVariable = 'scan') => action('browser.accessibility.assert.scan', { scanVariable })
const stock = (variableName: string) => action('browser.store.store.element.text', { variableName, elementName: '#x' })
const mock = (mockName = 'mock', path = '/items', queryJson = '{}') =>
  action('browser.network.mock.json', { mockName, path, queryJson })
const hits = (mockName = 'mock') => action('browser.network.mock.assert.hits', { mockName })
const remove = (mockName = 'mock') => action('browser.network.mock.remove', { mockName })
const step = (id: string, a: ReturnType<typeof action>) => ({ stepId: id, ...a })
const n = (id: string, stepId = id): FlowNode => ({ kind: 'action', id, stepId })
const condition = { kind: 'literal', value: true } as const

describe('explicit native flow resource metadata', () => {
  it('covers published advanced resource inputs and outputs and all stock variable reference fields', () => {
    const advancedFields = new Set([
      'variableName',
      'responseName',
      'outputName',
      'outputType',
      'mockName',
      'comparisonVariable',
      'diffVariable',
      'scanVariable',
    ])
    for (const desc of nativeAdvancedActionSourceDescriptors) {
      const fields = nativeFlowResourceFields(desc.id)
      for (const input of desc.inputs.filter(i => advancedFields.has(i.name)))
        expect(fields, desc.id + '.' + input.name).toContain(input.name)
      for (const output of desc.outputs ?? []) expect(fields, desc.id + '.' + output.name).toContain(output.name)
    }
    const stockFields = new Set(['variableName', 'filenameVariable', 'pathVariable', 'downloadVariable'])
    for (const desc of builtInStepDefinitions) {
      for (const input of desc.inputs.filter(i => stockFields.has(i.name)))
        expect(nativeFlowResourceFields(desc.identity.id), desc.identity.id + '.' + input.name).toContain(input.name)
    }
    expect(nativeFlowResourceContract('api.request.get')?.writes).toEqual([
      { field: 'responseName', kind: 'apiResponse', sensitivity: 'observed', once: true },
    ])
    expect(nativeFlowResourceContract('browser.visual.compare.baseline')?.writes).toMatchObject([
      { field: 'comparisonVariable', kind: 'visualComparison', once: true },
      { field: 'diffVariable', kind: 'screenshot', once: true },
    ])
    expect(nativeFlowResourceContract('browser.accessibility.scan')?.writes).toMatchObject([
      { field: 'scanVariable', kind: 'accessibilityScan', once: true },
    ])
    expect(writesNativeFlowValue(status(), 'items')).toBe(false)
    expect(writesNativeFlowValue(extract(), 'items')).toBe(false)
    expect(writesNativeFlowValue(extract(), 'names')).toBe(true)
    expect(writesNativeFlowValue(compare(), 'comp')).toBe(true)
    expect(writesNativeFlowValue(visualAssert(), 'comp')).toBe(false)
  })

  it('retains API handles across multiple readers, exposes only explicit typed extraction and forbids write-once collisions', () => {
    const store = new NativeFlowResourceStore()
    expect(() => store.apply(extract())).toThrow(/definitely assigned/)
    store.apply(get())
    store.apply(status())
    store.apply(extract())
    store.apply(status())
    expect(store.scalar('items')).toBeUndefined()
    expect(store.scalar('names')).toEqual({ type: 'string[]', sensitivity: 'observed' })
    expect(() => store.apply(get())).toThrow(/write-once/)
    expect(() => store.apply(extract())).toThrow(/write-once/)
    expect(() => store.apply(stock('items'))).toThrow(/write-once/)
    expect(() => store.apply(stock('names'))).toThrow(/write-once/)
    const incompatible = new NativeFlowResourceStore()
    incompatible.apply(stock('items'))
    expect(() => incompatible.apply(status())).toThrow(/compatible type/)
    expect(() => incompatible.apply(get())).toThrow(/write-once/)
    expect(() =>
      new NativeFlowResourceStore().apply(
        action('api.response.extract.json', { responseName: 'missing', outputName: 'names', outputType: 'secret' }),
      ),
    ).toThrow()
  })

  it('intersects definite typed assignments and unions possible write-once reservations across branches', () => {
    const empty = new NativeFlowResourceStore()
    const a = empty.clone()
    a.apply(get())
    const optional = NativeFlowResourceStore.intersect(a, empty)
    expect(() => optional.apply(status())).toThrow(/definitely assigned/)
    expect(() => optional.apply(get())).toThrow(/write-once/)
    const b = empty.clone()
    b.apply(get())
    const both = NativeFlowResourceStore.intersect(a, b)
    both.apply(status())
    expect(() => both.apply(get())).toThrow(/write-once/)
    const c = empty.clone()
    c.apply(stock('label'))
    const d = empty.clone()
    d.apply(action('browser.random.data.generate.random.first.name.and.save.in.variable', { variableName: 'label' }))
    expect(NativeFlowResourceStore.intersect(c, d).scalar('label')).toEqual({ type: 'string', sensitivity: 'observed' })
  })

  it('preserves stock repeated capture and download semantics but guards visual/axe opaque write-once metrics and immediacy', () => {
    const store = new NativeFlowResourceStore()
    store.apply(screenshot())
    store.apply(screenshot())
    expect(store.scalar('shot')).toBeUndefined()
    store.apply(compare())
    store.apply(visualAssert())
    expect(store.scalar('comp')).toBeUndefined()
    expect(store.scalar('diff')).toBeUndefined()
    expect(() => store.apply(screenshot('diff'))).toThrow(/write-once/)
    expect(() => store.apply(compare())).toThrow(/write-once/)
    store.apply(scan())
    store.apply(axeAssert())
    expect(store.scalar('scan')).toBeUndefined()
    expect(() => store.apply(scan())).toThrow(/write-once/)
    const wrong = new NativeFlowResourceStore()
    wrong.apply(stock('shot'))
    expect(() => wrong.apply(compare())).toThrow(/compatible type/)
    const visual = new NativeFlowResourceStore()
    visual.apply(stable())
    expect(() => visual.apply(stable())).toThrow(/write-once/)
    const metric = new NativeFlowResourceStore()
    metric.apply(scan())
    expect(() => metric.apply(stock('label'))).toThrow(/immediately follow/)
    const missing = new NativeFlowResourceStore()
    missing.apply(scan())
    expect(() => missing.assertComplete()).toThrow(/following explicit assertion/)
    const asserted = missing.clone()
    asserted.apply(axeAssert())
    expect(() => NativeFlowResourceStore.intersect(missing, asserted)).toThrow(/every flow path/)
  })

  it('tracks exact download handle versus artifact path and masks generated secret values', () => {
    const store = new NativeFlowResourceStore()
    store.apply(action('browser.downloads.click.and.store.download', { variableName: 'download' }))
    store.apply(action('browser.download.assertion.assert.stored.download.filename', { variableName: 'download' }))
    expect(() => store.apply(action('browser.forms.upload.stored.file', { variableName: 'download' }))).toThrow(
      /compatible type/,
    )
    store.apply(
      action('browser.downloads.click.and.wait.for.download', { filenameVariable: 'filename', pathVariable: 'file' }),
    )
    store.apply(action('browser.download.assertion.assert.download.path.available', { variableName: 'file' }))
    store.apply(action('artifact.file.assert.json.equals', { variableName: 'file' }))
    expect(store.scalar('file')).toBeUndefined()
    expect(store.scalar('filename')).toEqual({ type: 'string', sensitivity: 'observed' })
    store.apply(
      action('browser.random.data.generate.random.password.and.save.in.variable', { variableName: 'privateValue' }),
    )
    expect(store.scalar('privateValue')).toEqual({ type: 'string', sensitivity: 'sensitive' })
    store.apply(action('browser.input.fill.input.with.stored.value', { variableName: 'privateValue' }))
    expect(() =>
      store.apply(
        action('browser.text.assertion.assert.element.contains.stored.variable.text', { variableName: 'privateValue' }),
      ),
    ).toThrow(/compatible type/)
    expect(() => store.apply(stock('privateValue'))).toThrow(/write-once/)
  })

  it('enforces branch-complete mock installation/hit/removal, rejects duplicates and admits explicit reuse after removal', () => {
    const store = new NativeFlowResourceStore()
    expect(() => store.apply(hits())).toThrow(/definitely installed/)
    store.apply(mock('one', '/items', '{"b":"2","a":"1"}'))
    expect(() => store.apply(mock('two', '/items', '{"a":"1","b":"2"}'))).toThrow(/already be installed/)
    expect(() => store.apply(mock('one', '/other'))).toThrow(/already be installed/)
    const removed = store.clone()
    removed.apply(hits('one'))
    removed.apply(remove('one'))
    removed.assertComplete()
    expect(() => removed.apply(remove('one'))).toThrow(/definitely installed/)
    removed.apply(mock('one'))
    removed.apply(remove('one'))
    expect(() => removed.forTeardown().apply(mock('one'))).toThrow(/already be installed/)
    expect(() => removed.forTeardown().apply(mock('other', '/items', '{"a":"1","b":"2"}'))).toThrow(
      /already be installed/,
    )
    const optional = NativeFlowResourceStore.intersect(store, removed)
    expect(() => optional.apply(remove('one'))).toThrow(/definitely installed/)
    expect(() => optional.apply(mock('one'))).toThrow(/already be installed/)
    expect(() => optional.assertComplete()).toThrow(/every successful flow path/)
  })

  it('rejects uncertain setup/body consumption and resource writes in optional/repeated AST occurrences', () => {
    const steps = [
      step('open', action('browser.navigation.goto', { url: '/' })),
      step('get', get()),
      step('status', status()),
      step('clean', action('browser.navigation.goto', { url: '/cleanup' })),
    ]
    const flow: NativeScenarioFlow = {
      version: 1,
      setup: [n('open')],
      body: [{ kind: 'if', id: 'maybe', condition, then: [n('get')], else: [] }, n('status')],
      teardown: [n('clean')],
    }
    expect(() => prepareNativeFlow({ steps, flow })).toThrow(/definitely assigned/)
    flow.body = [{ kind: 'if', id: 'maybe', condition, then: [n('get')], else: [n('getElse', 'get')] }, n('status')]
    expect(prepareNativeFlow({ steps, flow }).steps).toHaveLength(5)
    flow.body = [{ kind: 'repeat', id: 'repeat', count: 2, children: [n('get'), n('status')] }]
    expect(() => prepareNativeFlow({ steps, flow })).toThrow(/write-once/)
    flow.body = [n('get')]
    flow.teardown = [n('status'), n('clean')]
    expect(() => prepareNativeFlow({ steps, flow })).toThrow(/definitely assigned/)
    flow.body = [n('get'), n('status')]
    flow.teardown = [n('getAgain', 'get'), n('clean')]
    expect(() => prepareNativeFlow({ steps, flow })).toThrow(/write-once/)
    flow.teardown = [n('clean')]
    expect(prepareNativeFlow({ steps, flow }).steps).toHaveLength(4)
    const loopSteps = [
      steps[0],
      step('listGet', get('listResponse')),
      step('listExtract', extract('listResponse', 'names')),
      step('itemGet', get('itemResponse')),
      step('itemStatus', status('itemResponse')),
    ]
    const listFlow: NativeScenarioFlow = {
      version: 1,
      setup: [n('open'), n('listGet'), n('listExtract')],
      body: [
        {
          kind: 'foreachStored',
          id: 'items',
          source: 'names',
          binding: 'name',
          maxItems: 2,
          children: [n('itemGet'), n('itemStatus')],
        },
      ],
      teardown: [],
    }
    expect(() => prepareNativeFlow({ steps: loopSteps, flow: listFlow })).toThrow(/write-once/)
    const fileSteps = [...steps, step('file', action('artifact.file.assert.json.equals', { variableName: 'file' }))]
    flow.body.push(n('file'))
    expect(() => prepareNativeFlow({ steps: fileSteps, flow })).toThrow(
      /Reviewed file assertions cannot mix direct API/,
    )
  })
})
