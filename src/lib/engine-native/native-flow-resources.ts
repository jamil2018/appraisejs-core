import type { FlowSensitivity, FlowType } from './native-scenario-flow'

/**
 * Explicit native Action data effects. Names are reviewed literals, never a
 * dynamic expression or runtime code dispatch. Opaque handles cannot be used
 * as scalar flow expressions. A missing operation has no declared data effect;
 * registry coverage tests must keep all native stored-value inputs/outputs
 * represented here, instead of guessing from arbitrary field names.
 */
type Kind =
  | FlowType
  | 'url'
  | 'syntheticString'
  | 'secret'
  | 'apiResponse'
  | 'screenshot'
  | 'download'
  | 'artifactPath'
  | 'popup'
  | 'visualComparison'
  | 'accessibilityScan'
type Value = { kinds: readonly Kind[]; sensitivity: FlowSensitivity }
type Read = { field: string; kinds: readonly Kind[] }
type Write = { field: string; kind: Kind | 'extracted'; sensitivity: FlowSensitivity; once?: boolean }
export type NativeFlowResourceContract = {
  reads?: readonly Read[]
  writes?: readonly Write[]
  mock?: 'install' | 'read' | 'remove'
  pending?: { assertion: string; field: string }
}
type Step = { operationId: string; inputs: Record<string, unknown> }
const read = (field: string, ...kinds: Kind[]): Read => ({ field, kinds })
const write = (field: string, kind: Write['kind'], sensitivity: FlowSensitivity = 'observed', once = false): Write => ({
  field,
  kind,
  sensitivity,
  once,
})
const contract = (reads: readonly Read[] = [], writes: readonly Write[] = []): NativeFlowResourceContract => ({
  reads,
  writes,
})
const stringKinds = ['string', 'syntheticString', 'url'] as const
const dataEffects = new Map<string, NativeFlowResourceContract>([
  ...[
    'browser.store.store.element.text',
    'browser.store.store.text.input.text',
    'browser.store.store.textarea.text',
    'browser.data.diagnostics.store.element.attribute',
    'browser.data.diagnostics.store.page.title',
    'browser.synchronization.wait.for.dialog',
  ].map(id => [id, contract([], [write('variableName', 'string')])] as const),
  ['browser.data.diagnostics.store.current.url', contract([], [write('variableName', 'url')])],
  ...['address', 'email', 'first.name', 'full.name', 'last.name', 'phone', 'unique.text'].map(
    id =>
      [
        'browser.random.data.generate.random.' + id + '.and.save.in.variable',
        contract([], [write('variableName', 'syntheticString', 'synthetic')]),
      ] as const,
  ),
  [
    'browser.random.data.generate.random.password.and.save.in.variable',
    contract([], [write('variableName', 'secret', 'sensitive', true)]),
  ],
  ['browser.synchronization.wait.for.popup', contract([], [write('variableName', 'popup', 'observed', true)])],
  ['browser.input.fill.input.with.stored.value', contract([read('variableName', ...stringKinds, 'secret')])],
  [
    'browser.text.assertion.assert.element.contains.stored.variable.text',
    contract([read('variableName', ...stringKinds)]),
  ],
  ['browser.browser.state.navigate.to.stored.url', contract([read('variableName', 'url')])],
  ['browser.browser.state.set.storage.from.variable', contract([read('variableName', ...stringKinds)])],
  [
    'browser.data.diagnostics.log.stored.variable',
    contract([read('variableName', ...stringKinds, 'secret', 'download', 'artifactPath', 'screenshot', 'popup')]),
  ],
  // Stock captures and downloads may replace an ordinary variable in a loop;
  // their immutable artifact receipts are independently keyed by occurrence.
  ['browser.data.diagnostics.capture.page.screenshot', contract([], [write('variableName', 'screenshot')])],
  ['browser.pointer.capture.element.screenshot', contract([], [write('variableName', 'screenshot')])],
  ['browser.downloads.click.and.store.download', contract([], [write('variableName', 'download')])],
  ['browser.downloads.wait.for.download.event', contract([], [write('variableName', 'download')])],
  [
    'browser.downloads.click.and.wait.for.download',
    contract([], [write('filenameVariable', 'string'), write('pathVariable', 'artifactPath')]),
  ],
  ['browser.downloads.save.download.to.path', contract([read('downloadVariable', 'download')])],
  ['browser.download.assertion.assert.downloaded.filename', contract([read('variableName', 'string')])],
  ['browser.download.assertion.assert.stored.download.filename', contract([read('variableName', 'download')])],
  ['browser.download.assertion.assert.download.path.available', contract([read('variableName', 'artifactPath')])],
  ['browser.forms.upload.stored.file', contract([read('variableName', 'artifactPath')])],
  ...['get', 'head', 'post', 'put', 'patch', 'delete'].map(
    method =>
      ['api.request.' + method, contract([], [write('responseName', 'apiResponse', 'observed', true)])] as const,
  ),
  ...['status', 'json.equals', 'json.exists', 'header.equals'].map(
    assertion => ['api.response.assert.' + assertion, contract([read('responseName', 'apiResponse')])] as const,
  ),
  [
    'api.response.extract.json',
    contract([read('responseName', 'apiResponse')], [write('outputName', 'extracted', 'observed', true)]),
  ],
  ['browser.network.mock.json', { mock: 'install' }],
  ['browser.network.mock.fail', { mock: 'install' }],
  ['browser.network.mock.assert.hits', { mock: 'read' }],
  ['browser.network.mock.remove', { mock: 'remove' }],
  ...['json.equals', 'csv.cell', 'pdf.contains'].map(
    type => ['artifact.file.assert.' + type, contract([read('variableName', 'download', 'artifactPath')])] as const,
  ),
  ['browser.visual.capture.stable', contract([], [write('variableName', 'screenshot', 'observed', true)])],
  [
    'browser.visual.compare.baseline',
    {
      reads: [read('variableName', 'screenshot')],
      writes: [
        write('comparisonVariable', 'visualComparison', 'observed', true),
        write('diffVariable', 'screenshot', 'observed', true),
      ],
      pending: { assertion: 'browser.visual.assert.comparison', field: 'comparisonVariable' },
    },
  ],
  ['browser.visual.assert.comparison', contract([read('comparisonVariable', 'visualComparison')])],
  [
    'browser.accessibility.scan',
    {
      writes: [write('scanVariable', 'accessibilityScan', 'observed', true)],
      pending: { assertion: 'browser.accessibility.assert.scan', field: 'scanVariable' },
    },
  ],
  ['browser.accessibility.assert.scan', contract([read('scanVariable', 'accessibilityScan')])],
])
const namePattern = /^[A-Za-z_][A-Za-z0-9_.-]{0,100}$/
const poisonNames = new Set(['__proto__', 'prototype', 'constructor'])
function name(step: Step, field: string) {
  const value = step.inputs[field]
  if (typeof value !== 'string' || !namePattern.test(value) || poisonNames.has(value))
    throw Error('Native resource requires an exact reviewed name: ' + step.operationId + '.' + field)
  return value
}
const scalarTypes = new Set<Kind>(['string', 'number', 'boolean', 'string[]'])
const sensitivityRank: Record<FlowSensitivity, number> = { synthetic: 0, observed: 1, sensitive: 2 }
const join = (a: FlowSensitivity, b: FlowSensitivity) => (sensitivityRank[a] >= sensitivityRank[b] ? a : b)
const mergeSets = <T>(a: Set<T>, b: Set<T>) => new Set([...a, ...b])
type Pending = { assertion: string; field: string; name: string }

export function nativeFlowResourceContract(operationId: string): NativeFlowResourceContract | undefined {
  const descriptor = dataEffects.get(operationId)
  return descriptor && structuredClone(descriptor)
}

export function nativeFlowResourceFields(operationId: string): readonly string[] {
  const effects = dataEffects.get(operationId)
  return [
    ...(effects?.reads ?? []).map(r => r.field),
    ...(effects?.writes ?? []).flatMap(w => (w.kind === 'extracted' ? [w.field, 'outputType'] : [w.field])),
    ...(effects?.mock ? ['mockName'] : []),
  ]
}
export function writesNativeFlowValue(step: Step, value: string): boolean {
  return !!dataEffects.get(step.operationId)?.writes?.some(w => step.inputs[w.field] === value)
}

function mockTarget(step: Step): string {
  // Runtime validates origin/path/query and method separately. This authoring
  // identity mirrors its same-target uniqueness; no URL is ever fetched here.
  const raw = step.inputs.queryJson
  if (typeof step.inputs.path !== 'string' || (typeof raw !== 'string' && raw !== undefined))
    throw Error('Native mock requires exact reviewed path/query.')
  const query = JSON.parse(typeof raw === 'string' ? raw : '{}')
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw Error('Invalid reviewed mock query.')
  return JSON.stringify([step.inputs.path, Object.entries(query).toSorted(([a], [b]) => a.localeCompare(b))])
}

/** Definite assignment intersects paths; possible assignment and write-once
 * reservations union them. Optional loop iterations cannot establish a
 * definite handle, nor can later code reuse a conditionally-written name. */
export class NativeFlowResourceStore {
  private definite = new Map<string, Value>()
  private possible = new Set<string>()
  private reserved = new Set<string>()
  private definiteMocks = new Set<string>()
  private possibleMocks = new Map<string, Set<string>>()
  private mockHistory = new Map<string, Set<string>>()
  private priorUncertainMocks = new Map<string, Set<string>>()
  private pending: Pending | undefined

  clone(): NativeFlowResourceStore {
    const out = new NativeFlowResourceStore()
    out.definite = new Map(this.definite)
    out.possible = new Set(this.possible)
    out.reserved = new Set(this.reserved)
    out.definiteMocks = new Set(this.definiteMocks)
    out.possibleMocks = new Map([...this.possibleMocks].map(([k, v]) => [k, new Set(v)]))
    out.mockHistory = new Map([...this.mockHistory].map(([k, v]) => [k, new Set(v)]))
    out.priorUncertainMocks = new Map([...this.priorUncertainMocks].map(([k, v]) => [k, new Set(v)]))
    out.pending = this.pending
    return out
  }

  forTeardown(): NativeFlowResourceStore {
    // Main/setup may fail at any prior occurrence. Do not allow teardown to
    // read presumed outputs, or to collide with a possibly already-created
    // write-once value or still-installed mock. Locally authored cleanup
    // resources remain available under explicit new names.
    const out = new NativeFlowResourceStore()
    out.possible = new Set(this.possible)
    out.reserved = new Set(this.reserved)
    out.priorUncertainMocks = new Map([...this.mockHistory].map(([k, v]) => [k, new Set(v)]))
    return out
  }

  scalar(name: string): { type: FlowType; sensitivity: FlowSensitivity } | undefined {
    const value = this.definite.get(name)
    if (!value) return undefined
    const kinds = new Set(
      value.kinds.map(kind => (['url', 'syntheticString', 'secret'].includes(kind) ? 'string' : kind)),
    )
    const kind = [...kinds][0]
    if (kinds.size !== 1 || !scalarTypes.has(kind)) return undefined
    return { type: kind as FlowType, sensitivity: value.sensitivity }
  }

  static intersect(a: NativeFlowResourceStore, b: NativeFlowResourceStore): NativeFlowResourceStore {
    const out = new NativeFlowResourceStore()
    for (const [key, value] of a.definite) {
      const other = b.definite.get(key)
      if (other)
        out.definite.set(key, {
          kinds: [...new Set([...value.kinds, ...other.kinds])],
          sensitivity: join(value.sensitivity, other.sensitivity),
        })
    }
    out.possible = mergeSets(a.possible, b.possible)
    out.reserved = mergeSets(a.reserved, b.reserved)
    out.definiteMocks = new Set([...a.definiteMocks].filter(k => b.definiteMocks.has(k)))
    for (const key of new Set([...a.possibleMocks.keys(), ...b.possibleMocks.keys()]))
      out.possibleMocks.set(
        key,
        mergeSets(a.possibleMocks.get(key) ?? new Set(), b.possibleMocks.get(key) ?? new Set()),
      )
    for (const key of new Set([...a.mockHistory.keys(), ...b.mockHistory.keys()]))
      out.mockHistory.set(key, mergeSets(a.mockHistory.get(key) ?? new Set(), b.mockHistory.get(key) ?? new Set()))
    for (const key of new Set([...a.priorUncertainMocks.keys(), ...b.priorUncertainMocks.keys()]))
      out.priorUncertainMocks.set(
        key,
        mergeSets(a.priorUncertainMocks.get(key) ?? new Set(), b.priorUncertainMocks.get(key) ?? new Set()),
      )
    // A metric action promises the next executed occurrence is its assertion,
    // not merely the next textual node on a different branch.
    if (JSON.stringify(a.pending) !== JSON.stringify(b.pending))
      throw Error('Native metric assertion must immediately follow its producer on every flow path.')
    out.pending = a.pending
    return out
  }

  apply(step: Step) {
    if (this.pending) {
      if (step.operationId !== this.pending.assertion || step.inputs[this.pending.field] !== this.pending.name)
        throw Error('Native metric assertion must immediately follow its producer on every flow path.')
      this.pending = undefined
    }
    const effects = dataEffects.get(step.operationId)
    if (!effects) return
    for (const r of effects.reads ?? []) {
      const ref = name(step, r.field)
      const value = this.definite.get(ref)
      if (!value || !value.kinds.every(kind => r.kinds.includes(kind)))
        throw Error(
          'Native resource must be definitely assigned with its exact compatible type: ' +
            step.operationId +
            '.' +
            r.field,
        )
    }
    const outputs = new Set<string>()
    for (const w of effects.writes ?? []) {
      const ref = name(step, w.field)
      const kind = w.kind === 'extracted' ? step.inputs.outputType : w.kind
      if (w.kind === 'extracted' && !scalarTypes.has(kind as Kind)) throw Error('Invalid typed API extraction output.')
      if (outputs.has(ref)) throw Error('Native resource outputs must be distinct.')
      outputs.add(ref)
      if ((w.once && this.possible.has(ref)) || this.reserved.has(ref))
        throw Error(
          'Native write-once resource may already be assigned on a flow path: ' + step.operationId + '.' + w.field,
        )
      this.definite.set(ref, { kinds: [kind as Kind], sensitivity: w.sensitivity })
      this.possible.add(ref)
      if (w.once) this.reserved.add(ref)
    }
    if (effects.pending) this.pending = { ...effects.pending, name: name(step, effects.pending.field) }
    if (effects.mock) {
      const ref = name(step, 'mockName')
      if (effects.mock === 'install') {
        const target = mockTarget(step)
        if (
          this.possibleMocks.has(ref) ||
          this.priorUncertainMocks.has(ref) ||
          this.possibleMocks.size >= 16 ||
          [...this.possibleMocks.values(), ...this.priorUncertainMocks.values()].some(targets => targets.has(target))
        )
          throw Error('Native mock may already be installed for this name or target on a flow path.')
        this.definiteMocks.add(ref)
        this.possibleMocks.set(ref, new Set([target]))
        this.mockHistory.set(ref, mergeSets(this.mockHistory.get(ref) ?? new Set(), new Set([target])))
      } else {
        if (!this.definiteMocks.has(ref)) throw Error('Native mock must be definitely installed on every flow path.')
        if (effects.mock === 'remove') {
          this.definiteMocks.delete(ref)
          this.possibleMocks.delete(ref)
        }
      }
    }
  }

  assertComplete() {
    if (this.pending) throw Error('Native metric action requires a following explicit assertion on every flow path.')
    if (this.possibleMocks.size)
      throw Error('Native browser mock must be explicitly removed on every successful flow path.')
  }
}
