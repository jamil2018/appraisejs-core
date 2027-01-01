import { createHash } from 'node:crypto'
import { z } from 'zod'

/** Scenario authoring is declarative. This module is imported only by preparation,
 * never by a materialized native package. Runtime source contains ordinary JS. */
const safeName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/)
const safeId = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/)
const printable = z.string().max(2000)
const scalar = z.union([printable, z.number().finite(), z.boolean(), z.array(printable).max(128)])
export type FlowValue = string | number | boolean | string[]
export type FlowType = 'string' | 'number' | 'boolean' | 'string[]'
export type FlowSensitivity = 'synthetic' | 'observed' | 'sensitive'
export type FlowExpression =
  | { kind: 'literal'; value: FlowValue }
  | { kind: 'reference'; name: string; source: 'binding' | 'stored'; type: FlowType }
  | {
      kind: 'equal' | 'contains' | 'add' | 'subtract' | 'multiply' | 'divide' | 'concat' | 'lessThan'
      left: FlowExpression
      right: FlowExpression
    }
  | {
      kind: 'not' | 'lower' | 'upper' | 'trim' | 'number' | 'length' | 'dateEpoch' | 'formatDate'
      value: FlowExpression
    }
  | { kind: 'regexMatch' | 'regexExtract'; value: FlowExpression; pattern: string; ignoreCase: boolean }
  | { kind: 'jsonPointer'; value: FlowExpression; pointer: string; type: FlowType }
  | { kind: 'arrayAt'; value: FlowExpression; index: number }
export type FlowNode =
  | { kind: 'action'; id: string; stepId: string; inputs?: Record<string, FlowExpression> }
  | { kind: 'group'; id: string; name: string; children: FlowNode[] }
  | { kind: 'if'; id: string; condition: FlowExpression; then: FlowNode[]; else: FlowNode[] }
  | { kind: 'repeat'; id: string; count: number; children: FlowNode[] }
  | { kind: 'foreach'; id: string; binding: string; values: FlowValue[]; children: FlowNode[] }
  | { kind: 'foreachStored'; id: string; binding: string; source: string; maxItems: number; children: FlowNode[] }
  | {
      kind: 'parameters'
      id: string
      rows: Array<{ id: string; values: Record<string, FlowValue> }>
      children: FlowNode[]
    }
export type NativeScenarioFlow = {
  version: 1
  setup: FlowNode[]
  body: FlowNode[]
  teardown: FlowNode[]
}
const type = z.enum(['string', 'number', 'boolean', 'string[]'])
const expression: z.ZodType<FlowExpression> = z.lazy(() =>
  z.union([
    z.object({ kind: z.literal('literal'), value: scalar }).strict(),
    z.object({ kind: z.literal('arrayAt'), value: expression, index: z.number().int().min(0).max(127) }).strict(),
    z.object({ kind: z.literal('reference'), name: safeName, source: z.enum(['binding', 'stored']), type }).strict(),
    z
      .object({
        kind: z.enum(['equal', 'contains', 'add', 'subtract', 'multiply', 'divide', 'concat', 'lessThan']),
        left: expression,
        right: expression,
      })
      .strict(),
    z
      .object({
        kind: z.enum(['not', 'lower', 'upper', 'trim', 'number', 'length', 'dateEpoch', 'formatDate']),
        value: expression,
      })
      .strict(),
    z
      .object({
        kind: z.enum(['regexMatch', 'regexExtract']),
        value: expression,
        pattern: z.string().min(1).max(128),
        ignoreCase: z.boolean(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('jsonPointer'),
        value: expression,
        pointer: z
          .string()
          .max(256)
          .refine(v => v === '' || (v.startsWith('/') && !/~(?![01])/u.test(v))),
        type,
      })
      .strict(),
  ]),
)
const node: z.ZodType<FlowNode> = z.lazy(() =>
  z.union([
    z
      .object({
        kind: z.literal('action'),
        id: safeName,
        stepId: safeId,
        inputs: z.record(safeName, expression).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('group'),
        id: safeName,
        name: printable.min(1),
        children: z.array(node).min(1).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal('if'),
        id: safeName,
        condition: expression,
        then: z.array(node).min(1).max(128),
        else: z.array(node).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal('repeat'),
        id: safeName,
        count: z.number().int().min(1).max(16),
        children: z.array(node).min(1).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal('foreach'),
        id: safeName,
        binding: safeName,
        values: z.array(scalar).min(1).max(16),
        children: z.array(node).min(1).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal('foreachStored'),
        id: safeName,
        binding: safeName,
        source: safeName,
        maxItems: z.number().int().min(1).max(16),
        children: z.array(node).min(1).max(128),
      })
      .strict(),
    z
      .object({
        kind: z.literal('parameters'),
        id: safeName,
        rows: z
          .array(z.object({ id: safeName, values: z.record(safeName, scalar) }).strict())
          .min(1)
          .max(16),
        children: z.array(node).min(1).max(128),
      })
      .strict(),
  ]),
)
// Guard recursive authoring inputs before parsing. No exotic object/prototype or circular references.
function boundedShape(value: unknown) {
  let count = 0
  const seen = new Set<object>()
  function visit(v: unknown, depth: number) {
    if (++count > 16000 || depth > 32) throw Error('Native scenario authoring shape exceeds its bound.')
    if (!v || typeof v !== 'object') return
    if (seen.has(v)) throw Error('Native scenario authoring cannot contain cyclic/shared object references.')
    seen.add(v)
    if (!Array.isArray(v) && ![Object.prototype, null].includes(Object.getPrototypeOf(v)))
      throw Error('Native scenario expects plain records.')
    for (const item of Object.values(v)) visit(item, depth + 1)
    seen.delete(v)
  }
  visit(value, 0)
}
const flowSchema: z.ZodType<NativeScenarioFlow> = z
  .object({
    version: z.literal(1),
    setup: z.array(node).max(128),
    body: z.array(node).min(1).max(128),
    teardown: z.array(node).max(128),
  })
  .strict()
export const nativeScenarioFlowSchema = z.unknown().transform((v, ctx) => {
  try {
    boundedShape(v)
    return flowSchema.parse(v)
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid or oversized native scenario flow.' })
    return z.NEVER
  }
})
export const nativeVisualGroupsSchema = z
  .array(z.object({ id: safeId, name: printable.min(1), stepIds: z.array(safeId).min(2).max(128) }).strict())
  .max(128)
export type NativeVisualGroups = z.infer<typeof nativeVisualGroupsSchema>

type StepTemplate = {
  stepId: string
  operationId: string
  inputs: Record<string, unknown>
  reviewedExtension?: boolean
  locatorMode?: string
}
export type FlowGuard = { id: string; arm: 'then' | 'else' }
export const nativeFlowEvidenceSchema = z
  .object({
    version: z.literal(1),
    steps: z
      .array(
        z
          .object({
            stepId: safeId,
            templateStepId: safeId,
            phase: z.enum(['setup', 'body', 'teardown']),
            guards: z.array(z.object({ id: safeId, arm: z.enum(['then', 'else']) }).strict()).max(12),
          })
          .strict(),
      )
      .min(1)
      .max(128),
    branches: z
      .array(
        z
          .object({
            id: safeId,
            phase: z.enum(['setup', 'body', 'teardown']),
            guards: z.array(z.object({ id: safeId, arm: z.enum(['then', 'else']) }).strict()).max(12),
            at: z.number().int().nonnegative().max(128),
          })
          .strict(),
      )
      .max(128),
  })
  .strict()
export type NativeFlowEvidence = z.infer<typeof nativeFlowEvidenceSchema>
type Phase = 'setup' | 'body' | 'teardown'
type Bindings = Map<string, FlowValue | CompiledExpression>
type CompiledExpression = { type: FlowType; sensitivity: FlowSensitivity; source: string; constant?: FlowValue }
type CompiledNode =
  | { kind: 'action'; stepId: string; groups: string[] }
  | { kind: 'branch'; id: string; source: string; then: CompiledNode[]; else: CompiledNode[] }
type PreparedFlow<T extends StepTemplate> = {
  steps: T[]
  evidence?: NativeFlowEvidence
  setup: CompiledNode[]
  body: CompiledNode[]
  teardown: CompiledNode[]
  dynamicInputSources: Map<string, Record<string, string>>
  redactedInputSteps: Set<string>
  visualGroups: Map<string, string>
}
const q = (v: unknown) => JSON.stringify(v).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
const safeVariable = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
const sensitive = /pass(?:word|code|phrase)|secret|token|credential|authorization|api[_-]?key|session[_-]?id/i
const shortId = (label: string, path: string) =>
  'flow-' + label + '-' + createHash('sha256').update(path).digest('hex').slice(0, 40)
const literalType = (value: FlowValue): FlowType => (Array.isArray(value) ? 'string[]' : (typeof value as FlowType))
const sample = (t: FlowType): FlowValue =>
  t === 'string' ? 'sample' : t === 'number' ? 1 : t === 'string[]' ? ['sample'] : true
const rank: Record<FlowSensitivity, number> = { synthetic: 0, observed: 1, sensitive: 2 }
const join = (a: FlowSensitivity, b: FlowSensitivity) => (rank[a] > rank[b] ? a : b)
const knownStored = new Map<string, FlowSensitivity>([
  ...[
    'browser.store.store.element.text',
    'browser.store.store.text.input.text',
    'browser.store.store.textarea.text',
    'browser.data.diagnostics.store.element.attribute',
    'browser.data.diagnostics.store.page.title',
    'browser.data.diagnostics.store.current.url',
    'browser.synchronization.wait.for.dialog',
  ].map(x => [x, 'observed'] as const),
  ...['address', 'email', 'first.name', 'full.name', 'last.name', 'phone', 'unique.text'].map(
    x => ['browser.random.data.generate.random.' + x + '.and.save.in.variable', 'synthetic'] as const,
  ),
  ['browser.random.data.generate.random.password.and.save.in.variable', 'sensitive'],
])
type Store = Map<string, { type: FlowType; sensitivity: FlowSensitivity }>
const typedInputAllowlist: Record<string, Record<string, FlowType>> = {
  'browser.forms.fill': { value: 'string' },
  'browser.assertions.text': { text: 'string' },
  'browser.assertions.value': { value: 'string' },
  'browser.text.assertion.assert.element.equals.text': { elementText: 'string', shouldEqual: 'boolean' },
  'browser.assertions.text-contains': { elementText: 'string', shouldContain: 'boolean' },
}

function checkedRegex(pattern: string, ignoreCase: boolean) {
  let quantified = 0,
    inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\') {
      const next = pattern[++i]
      if (!next || !/[dDwWsS.^$*+?()[\]{}|\\-]/.test(next)) throw Error('Native regex escape is not qualified.')
      continue
    }
    if (ch === '[') {
      if (inClass) throw Error('Nested native regex classes are not qualified.')
      inClass = true
      continue
    }
    if (ch === ']') {
      if (!inClass) throw Error('Invalid native regex class.')
      inClass = false
      continue
    }
    if (inClass) continue
    if ('()|*+?'.includes(ch))
      throw Error('Native regex groups, alternation and unbounded quantifiers are not qualified.')
    if (ch === '{') {
      const match = /^\{(\d{1,2})(?:,(\d{1,2}))?\}/.exec(pattern.slice(i))
      if (
        !match ||
        ++quantified > 1 ||
        Number(match[1]) > 32 ||
        Number(match[2] ?? match[1]) > 64 ||
        Number(match[1]) > Number(match[2] ?? match[1])
      )
        throw Error('Native regex permits at most one bounded simple quantifier.')
      i += match[0].length - 1
    } else if (ch === '}') throw Error('Invalid native regex quantifier.')
  }
  if (inClass) throw Error('Unclosed native regex class.')
  try {
    new RegExp(pattern, ignoreCase ? 'i' : '')
  } catch {
    throw Error('Invalid native regex.')
  }
  return pattern
}

function compileExpression(expr: FlowExpression, bindings: Bindings, store: Store): CompiledExpression {
  if (expr.kind === 'literal')
    return { type: literalType(expr.value), sensitivity: 'synthetic', source: q(expr.value), constant: expr.value }
  if (expr.kind === 'reference') {
    if (!safeVariable.test(expr.name) || sensitive.test(expr.name))
      throw Error('Sensitive or invalid scenario data reference.')
    if (expr.source === 'binding') {
      const v = bindings.get(expr.name)
      if (v === undefined) throw Error('Missing or incorrectly typed scenario binding.')
      if (typeof v === 'object' && !Array.isArray(v)) {
        if (v.type !== expr.type) throw Error('Incorrectly typed dynamic scenario binding.')
        return v
      }
      if (literalType(v) !== expr.type) throw Error('Missing or incorrectly typed scenario binding.')
      return { type: expr.type, sensitivity: 'synthetic', source: q(v), constant: v }
    }
    const v = store.get(expr.name)
    if (!v || v.type !== expr.type || v.sensitivity === 'sensitive')
      throw Error('Stored flow value must be definitely assigned, typed and non-secret.')
    return {
      type: expr.type,
      sensitivity: v.sensitivity,
      source: 'flowRead(' + q(expr.name) + ',' + q(expr.type) + ')',
    }
  }
  if (expr.kind === 'regexMatch' || expr.kind === 'regexExtract') {
    const v = compileExpression(expr.value, bindings, store)
    if (v.type !== 'string') throw Error('Native regex requires a typed string.')
    return {
      type: expr.kind === 'regexMatch' ? 'boolean' : 'string',
      sensitivity: v.sensitivity,
      source:
        'flowRegex(' +
        v.source +
        ',' +
        q(checkedRegex(expr.pattern, expr.ignoreCase)) +
        ',' +
        q(expr.ignoreCase) +
        ',' +
        q(expr.kind === 'regexExtract') +
        ')',
    }
  }
  if (expr.kind === 'arrayAt') {
    const v = compileExpression(expr.value, bindings, store)
    if (v.type !== 'string[]') throw Error('Array index requires a typed list.')
    return { type: 'string', sensitivity: v.sensitivity, source: 'flowString((' + v.source + ')[' + expr.index + '])' }
  }
  if (expr.kind === 'jsonPointer') {
    const v = compileExpression(expr.value, bindings, store)
    if (v.type !== 'string') throw Error('JSON pointer requires string JSON.')
    return {
      type: expr.type,
      sensitivity: v.sensitivity,
      source: 'flowPointer(' + v.source + ',' + q(expr.pointer) + ',' + q(expr.type) + ')',
    }
  }
  if ('left' in expr) {
    const a = compileExpression(expr.left, bindings, store),
      b = compileExpression(expr.right, bindings, store)
    if (
      a.type !== b.type ||
      (['contains', 'concat'].includes(expr.kind) && a.type !== 'string') ||
      (['add', 'subtract', 'multiply', 'divide', 'lessThan'].includes(expr.kind) && a.type !== 'number')
    )
      throw Error('Scenario expression operands have incompatible types.')
    const kind = expr.kind
    const out: FlowType = ['equal', 'contains', 'lessThan'].includes(kind) ? 'boolean' : a.type
    const source =
      kind === 'equal'
        ? a.type === 'string[]'
          ? '(JSON.stringify(' + a.source + ') === JSON.stringify(' + b.source + '))'
          : '(' + a.source + ' === ' + b.source + ')'
        : kind === 'contains'
          ? '(' + a.source + ').includes(' + b.source + ')'
          : kind === 'lessThan'
            ? '(' + a.source + ' < ' + b.source + ')'
            : kind === 'concat'
              ? 'flowString((' + a.source + ' + ' + b.source + '))'
              : 'flowNumber((' +
                a.source +
                ' ' +
                ({ add: '+', subtract: '-', multiply: '*', divide: '/' } as const)[kind] +
                ' ' +
                b.source +
                '))'
    return { type: out, sensitivity: join(a.sensitivity, b.sensitivity), source }
  }
  const v = compileExpression(expr.value, bindings, store)
  if (expr.kind === 'not' && v.type === 'boolean')
    return { type: 'boolean', sensitivity: v.sensitivity, source: '(!' + v.source + ')' }
  if (expr.kind === 'lower' && v.type === 'string')
    return { type: 'string', sensitivity: v.sensitivity, source: '(' + v.source + ').toLowerCase()' }
  if (expr.kind === 'upper' && v.type === 'string')
    return { type: 'string', sensitivity: v.sensitivity, source: '(' + v.source + ').toUpperCase()' }
  if (expr.kind === 'trim' && v.type === 'string')
    return { type: 'string', sensitivity: v.sensitivity, source: '(' + v.source + ').trim()' }
  if (expr.kind === 'dateEpoch' && v.type === 'string')
    return { type: 'number', sensitivity: v.sensitivity, source: 'flowDateEpoch(' + v.source + ')' }
  if (expr.kind === 'formatDate' && v.type === 'number')
    return { type: 'string', sensitivity: v.sensitivity, source: 'flowDateText(' + v.source + ')' }
  if (expr.kind === 'number' && v.type === 'string')
    return { type: 'number', sensitivity: v.sensitivity, source: 'flowNumber(' + v.source + ')' }
  if (expr.kind === 'length' && (v.type === 'string' || v.type === 'string[]'))
    return { type: 'number', sensitivity: v.sensitivity, source: '(' + v.source + ').length' }
  throw Error('Invalid scenario transformation input type.')
}

function intersectAssigned(a: Store, b: Store): Store {
  return new Map(
    [...a].flatMap(([k, v]) => {
      const other = b.get(k)
      return other?.type === v.type
        ? [[k, { type: v.type, sensitivity: join(v.sensitivity, other.sensitivity) }] as const]
        : []
    }),
  )
}
function addStore(step: StepTemplate, store: Store) {
  const variable = step.inputs.variableName
  if (
    [
      'browser.input.fill.input.with.stored.value',
      'browser.text.assertion.assert.element.contains.stored.variable.text',
      'browser.browser.state.navigate.to.stored.url',
      'browser.browser.state.set.storage.from.variable',
      'browser.data.diagnostics.log.stored.variable',
      'browser.forms.upload.stored.file',
      'browser.download.assertion.assert.downloaded.filename',
      'browser.download.assertion.assert.stored.download.filename',
      'browser.download.assertion.assert.download.path.available',
    ].includes(step.operationId)
  )
    return
  // Unknown/opaque writes invalidate prior typing; no implicit promotion.
  for (const key of [
    'variableName',
    'filenameVariable',
    'pathVariable',
    'responseVariable',
    'artifactVariable',
    'responseName',
    'outputName',
  ]) {
    const name = step.inputs[key]
    if (typeof name === 'string') store.delete(name)
  }
  if (step.operationId === 'api.response.extract.json') {
    const name = step.inputs.outputName,
      kind = step.inputs.outputType
    if (
      typeof name === 'string' &&
      safeVariable.test(name) &&
      !sensitive.test(name) &&
      ['string', 'number', 'boolean', 'string[]'].includes(String(kind))
    )
      store.set(name, { type: kind as FlowType, sensitivity: 'observed' })
    return
  }
  if (typeof variable !== 'string') return
  const sensitivity = knownStored.get(step.operationId)
  if (sensitivity && safeVariable.test(variable)) store.set(variable, { type: 'string', sensitivity })
}

export function prepareNativeFlow<T extends StepTemplate>(testCase: {
  steps: T[]
  flow?: NativeScenarioFlow
  visualGroups?: NativeVisualGroups
  sessions?: readonly unknown[]
}): PreparedFlow<T> {
  const templates = new Map(testCase.steps.map(s => [s.stepId, s]))
  if (templates.size !== testCase.steps.length) throw Error('Duplicate scenario Action templates.')
  const visualGroups = new Map<string, string>()
  for (const block of nativeVisualGroupsSchema.parse(testCase.visualGroups ?? [])) {
    for (const id of block.stepIds) {
      if (!templates.has(id) || visualGroups.has(id))
        throw Error('Visual group must reference existing unique Actions.')
      visualGroups.set(id, block.name)
    }
  }
  const delta: PreparedFlow<T> = {
    steps: testCase.steps,
    setup: [],
    body: [],
    teardown: [],
    dynamicInputSources: new Map(),
    redactedInputSteps: new Set(),
    visualGroups,
  }
  if (!testCase.flow) return delta
  if (
    testCase.steps.some(
      s =>
        s.reviewedExtension ||
        s.locatorMode === 'journey' ||
        s.operationId === 'browser.forms.fill.configured.credential',
    )
  )
    throw Error('Executable flow does not yet admit managed Journey, custom or credential Actions.')
  const flow = nativeScenarioFlowSchema.parse(testCase.flow)
  // A flow is explicit over the whole saved scenario, not an implicit subset.
  const ids = new Set<string>(),
    used = new Set<string>()
  const validateNodes = (nodes: FlowNode[], depth: number) => {
    if (depth > 12) throw Error('Native flow nesting too deep.')
    for (const n of nodes) {
      if (ids.has(n.id)) throw Error('Duplicate native flow node identity.')
      ids.add(n.id)
      if (n.kind === 'action') {
        if (!templates.has(n.stepId)) throw Error('Missing exact Action template.')
        used.add(n.stepId)
      } else if (n.kind === 'if') {
        validateNodes(n.then, depth + 1)
        validateNodes(n.else, depth + 1)
      } else validateNodes(n.children, depth + 1)
    }
  }
  validateNodes(flow.setup, 0)
  validateNodes(flow.body, 0)
  validateNodes(flow.teardown, 0)
  if (ids.size > 128 || used.size !== templates.size)
    throw Error('Native flow must reference every saved Action template and stay within its node bound.')
  const flattened: T[] = []
  const evidence: NativeFlowEvidence = { version: 1, steps: [], branches: [] }
  function compile(
    nodes: FlowNode[],
    phase: Phase,
    prefix: string,
    bindings: Bindings,
    initial: Store,
    guards: FlowGuard[],
    groups: string[],
  ): { nodes: CompiledNode[]; store: Store } {
    let store = new Map(initial)
    const code: CompiledNode[] = []
    for (const n of nodes) {
      const path = prefix + '/' + n.id
      if (n.kind === 'action') {
        const template = templates.get(n.stepId)!
        const stepId = shortId('step', path)
        const inputs = { ...template.inputs }
        const dynamic: Record<string, string> = {}
        for (const [key, expr] of Object.entries(n.inputs ?? {})) {
          const allowed = typedInputAllowlist[template.operationId]?.[key]
          if (!allowed || !Object.hasOwn(inputs, key))
            throw Error('Native flow input reference is not qualified for ' + template.operationId + '.' + key)
          const v = compileExpression(expr, bindings, store)
          const readOnly =
            template.operationId.startsWith('browser.assertions.') ||
            template.operationId === 'browser.text.assertion.assert.element.equals.text'
          if (v.type !== allowed || v.sensitivity === 'sensitive' || (v.sensitivity === 'observed' && !readOnly))
            throw Error(
              'Native dynamic Action inputs require an exact non-sensitive synthetic value, except observed read-only assertions.',
            )
          if (v.sensitivity === 'observed') delta.redactedInputSteps.add(stepId)
          // Existing engine schemas validate a typed sample; runtime pure helper verifies the real value.
          inputs[key] = v.constant ?? sample(v.type)
          if (v.constant === undefined) dynamic[key] = v.source
        }
        if (Object.keys(dynamic).length) delta.dynamicInputSources.set(stepId, dynamic)
        const occurrence = { ...template, stepId, inputs } as T
        flattened.push(occurrence)
        if (flattened.length > 128) throw Error('Native flow exceeds 128 statically bounded Action occurrences.')
        evidence.steps.push({ stepId, templateStepId: n.stepId, phase, guards })
        addStore(occurrence, store)
        code.push({
          kind: 'action',
          stepId,
          groups: [...groups, ...(visualGroups.has(n.stepId) ? [visualGroups.get(n.stepId)!] : [])],
        })
      } else if (n.kind === 'if') {
        const v = compileExpression(n.condition, bindings, store)
        if (v.type !== 'boolean' || v.sensitivity === 'sensitive')
          throw Error('Native branch requires a non-secret boolean condition.')
        const id = shortId('branch', path)
        evidence.branches.push({ id, phase, guards, at: flattened.length })
        const t = compile(n.then, phase, path + '/then', bindings, store, [...guards, { id, arm: 'then' }], groups)
        const e = compile(n.else, phase, path + '/else', bindings, store, [...guards, { id, arm: 'else' }], groups)
        store = intersectAssigned(t.store, e.store)
        code.push({ kind: 'branch', id, source: v.source, then: t.nodes, else: e.nodes })
      } else if (n.kind === 'foreachStored') {
        if (bindings.has(n.binding) || sensitive.test(n.binding) || sensitive.test(n.source))
          throw Error('Stored-list scope has an invalid binding or source.')
        const v = store.get(n.source)
        if (!v || v.type !== 'string[]' || v.sensitivity === 'sensitive')
          throw Error('Stored-list foreach requires a definitely assigned non-secret typed list.')
        const writesSource = (child: FlowNode): boolean => {
          if (child.kind === 'action') {
            const step = templates.get(child.stepId)!
            return [
              'variableName',
              'filenameVariable',
              'pathVariable',
              'responseName',
              'outputName',
              'responseVariable',
              'artifactVariable',
            ].some(k => step.inputs[k] === n.source)
          }
          if (child.kind === 'if') return [...child.then, ...child.else].some(writesSource)
          return child.children.some(writesSource)
        }
        if (n.children.some(writesSource)) throw Error('Stored-list foreach cannot mutate its source list binding.')
        const source = 'flowList(flowRead(' + q(n.source) + ',"string[]"),' + n.maxItems + ')'
        for (let i = 0; i < n.maxItems; i++) {
          const id = shortId('branch', path + '/slot-' + i)
          evidence.branches.push({ id, phase, guards, at: flattened.length })
          const scope = new Map(bindings)
          scope.set(n.binding, {
            type: 'string',
            sensitivity: v.sensitivity,
            source: 'flowString((' + source + ')[' + i + '])',
          })
          const t = compile(
            n.children,
            phase,
            path + '/slot-' + i,
            scope,
            store,
            [...guards, { id, arm: 'then' }],
            [...groups, 'Stored list item ' + (i + 1)],
          )
          // Optional iterations cannot establish definite values for their successors.
          store = intersectAssigned(t.store, store)
          code.push({ kind: 'branch', id, source: '(' + source + ').length > ' + i, then: t.nodes, else: [] })
        }
      } else if (n.kind === 'group') {
        const next = compile(n.children, phase, path, bindings, store, guards, [...groups, n.name])
        store = next.store
        code.push(...next.nodes)
      } else {
        const rows =
          n.kind === 'repeat'
            ? Array.from({ length: n.count }, (_, i) => ({ id: String(i + 1), values: {} }))
            : n.kind === 'foreach'
              ? n.values.map((v, i) => ({ id: String(i + 1), values: { [n.binding]: v } }))
              : n.rows
        const rowIds = new Set<string>()
        for (const row of rows) {
          if (rowIds.has(row.id)) throw Error('Duplicate parameter-row identity.')
          rowIds.add(row.id)
          const scope = new Map(bindings)
          for (const [k, v] of Object.entries(row.values)) {
            if (scope.has(k) || sensitive.test(k))
              throw Error('Scenario bindings cannot shadow or contain sensitive references.')
            scope.set(k, v as FlowValue)
          }
          const next = compile(n.children, phase, path + '/' + row.id, scope, store, guards, [
            ...groups,
            n.kind + ' ' + row.id,
          ])
          store = next.store
          code.push(...next.nodes)
        }
      }
    }
    return { nodes: code, store }
  }
  const setup = compile(flow.setup, 'setup', 'setup', new Map(), new Map(), [], [])
  const body = compile(flow.body, 'body', 'body', new Map(), setup.store, [], [])
  // Setup/body may fail before writing any variable. Teardown cannot consume a
  // value that is only conditionally or partially established.
  const teardown = compile(flow.teardown, 'teardown', 'teardown', new Map(), new Map(), [], [])
  if (
    !flattened.length ||
    evidence.steps[0].guards.length ||
    evidence.steps[0].phase === 'teardown' ||
    (!['browser.navigation.goto', 'browser.navigation.navigate.to.environment.base.url'].includes(
      flattened[0].operationId,
    ) &&
      !(testCase.sessions?.length && flattened[0].operationId === 'browser.session.open'))
  )
    throw Error('First native flow occurrence must unconditionally open the selected environment.')
  return {
    ...delta,
    steps: flattened,
    evidence: nativeFlowEvidenceSchema.parse(evidence),
    setup: setup.nodes,
    body: body.nodes,
    teardown: teardown.nodes,
  }
}

/** Only the reviewed input fields receive actual runtime expressions. Other
 * Action arguments are literal validated values; never rewrite action source. */
export function nativeFlowInputSource(inputs: Record<string, unknown>, dynamic?: Record<string, string>) {
  if (!dynamic || !Object.keys(dynamic).length) return q(inputs)
  return (
    '{' +
    Object.entries(inputs)
      .map(
        ([k, v]) =>
          q(k) + ':' + (dynamic[k] === undefined ? q(v) : 'flowInput(' + dynamic[k] + ',' + q(typeof v) + ')'),
      )
      .join(',') +
    '}'
  )
}

export function renderNativeVisualGroups(calls: string[], steps: StepTemplate[], groups: Map<string, string>) {
  return calls
    .map((call, i) =>
      groups.has(steps[i].stepId) ? '  // Visual group ' + q(groups.get(steps[i].stepId)) + '\n' + call : call,
    )
    .join('\n')
}

/** Runtime helper definitions and static if/else statements emitted at
 * preparation, not interpreter dispatch. Repetitions are bounded and expanded
 * before review so each occurrence has an exact stable evidence identity. */
export function renderNativeFlow<T extends StepTemplate>(
  prepared: PreparedFlow<T>,
  calls: string[],
  engine: 'playwright' | 'selenium',
  resourceScope?: { caseId: string },
) {
  if (!prepared.evidence) return renderNativeVisualGroups(calls, prepared.steps, prepared.visualGroups)
  const byId = new Map(prepared.steps.map((s, i) => [s.stepId, calls[i]]))
  const variableMap = engine === 'playwright' ? 'state.variables' : 'context.variables'
  const record =
    engine === 'playwright'
      ? `const flowSkipped=(id,reason)=>test.info().annotations.push({type:'appraise.flowSkip',description:JSON.stringify({stepId:id,reason})})
  const flowDecision=(id,arm)=>test.info().annotations.push({type:'appraise.flowDecision',description:JSON.stringify({id,arm})})`
      : `const flowSkipped=(id,reason)=>t.diagnostic('APPRAISE_SELENIUM_FLOW_SKIP '+JSON.stringify({${resourceScope ? 'caseId:' + q(resourceScope.caseId) + ',' : ''}stepId:id,reason}))
  const flowDecision=(id,arm)=>t.diagnostic('APPRAISE_SELENIUM_FLOW_DECISION '+JSON.stringify({${resourceScope ? 'caseId:' + q(resourceScope.caseId) + ',' : ''}id,arm}))`
  const skip = (nodes: CompiledNode[], reason: 'branch' | 'blocked'): string =>
    nodes
      .map(n =>
        n.kind === 'action'
          ? 'flowSkipped(' + q(n.stepId) + ',' + q(reason) + ')'
          : skip(n.then, reason) + '\n' + skip(n.else, reason),
      )
      .join('\n')
  const render = (nodes: CompiledNode[], phase: Phase): string =>
    nodes
      .map(n => {
        const error = phase === 'teardown' ? 'flowCleanupError' : 'flowPrimaryError'
        if (n.kind === 'action') {
          const call = byId.get(n.stepId)!
          const run =
            'try {\n' +
            call +
            '\n} catch(error) { ' +
            error +
            ' ??= (error instanceof Error ? error : Error("Native flow Action failed.")) }'
          return (
            n.groups.map(name => '// Visual group ' + q(name)).join('\n') +
            '\n' +
            (phase === 'teardown'
              ? run
              : 'if (!flowPrimaryError) { ' + run + ' } else { flowSkipped(' + q(n.stepId) + ',"blocked") }')
          )
        }
        // Evaluate a decision once; unselected branch records explicit skip receipts.
        const branch =
          'let flowArm; try { flowArm = (' +
          n.source +
          ') ? "then" : "else"; flowDecision(' +
          q(n.id) +
          ', flowArm) } catch(error) { ' +
          error +
          ' ??= (error instanceof Error ? error : Error("Native flow condition failed.")); flowDecision(' +
          q(n.id) +
          ', "error") }\n' +
          'if (flowArm === "then") {\n' +
          render(n.then, phase) +
          '\n' +
          skip(n.else, 'branch') +
          '\n} else if (flowArm === "else") {\n' +
          skip(n.then, 'branch') +
          '\n' +
          render(n.else, phase) +
          '\n} else {\n' +
          skip(n.then, 'blocked') +
          '\n' +
          skip(n.else, 'blocked') +
          '\n}'
        return phase === 'teardown'
          ? '{\n' + branch + '\n}'
          : 'if (!flowPrimaryError) {\n' +
              branch +
              '\n} else {\n' +
              skip(n.then, 'blocked') +
              '\n' +
              skip(n.else, 'blocked') +
              '\n}'
      })
      .join('\n')
  return `  // Flow v1: exact bounded authored occurrence program; no runtime graph or code generation.
  if(process.env.APPRAISE_NATIVE_POLICY==='1'||process.env.APPRAISE_NATIVE_PERMISSION_MODE||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY) throw Error('Executable native flow is only qualified for standard reviewed independent targets.')
  let flowPrimaryError, flowCleanupError
  ${record}
  const flowInput=(v,kind)=>{if(kind==='string[]'){if(!Array.isArray(v)||v.length>128||v.some(x=>typeof x!=='string'||x.length>2000||/[\\u0000-\\u001f\\u007f]/.test(x)))throw Error('Native flow list does not satisfy its typed contract.');return v.slice()}if(typeof v!==kind||(kind==='number'&&!Number.isFinite(v))||(kind==='string'&&(v.length>2000||/[\\u0000-\\u001f\\u007f]/.test(v))))throw Error('Native flow value does not satisfy its typed contract.');return v}
  const flowNumber=v=>{if(typeof v!=='number'&&(typeof v!=='string'||!/^[-+]?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)$/.test(v)))throw Error('Native flow value is not a bounded number.');return flowInput(Number(v),'number')}
  const flowString=v=>flowInput(v,'string')
  const flowList=(v,max)=>{const list=flowInput(v,'string[]');if(list.length>max)throw Error('Observed flow list exceeds reviewed iteration bound.');return list}
  const flowRegex=(v,pattern,ignoreCase,extract)=>{flowString(v);const match=new RegExp(pattern,ignoreCase?'i':'').exec(v);if(!extract)return !!match;if(!match)throw Error('Native flow regex did not match.');return flowString(match[0])}
  const flowDateEpoch=v=>{if(typeof v!=='string'||!/^\\d{4}-\\d{2}-\\d{2}$/.test(v))throw Error('Native flow date requires ISO YYYY-MM-DD.');const n=Date.parse(v+'T00:00:00.000Z');if(!Number.isFinite(n)||new Date(n).toISOString().slice(0,10)!==v)throw Error('Invalid native flow date.');return n}
  const flowDateText=v=>{if(!Number.isSafeInteger(v)||Math.abs(v)>8640000000000000)throw Error('Invalid native flow date epoch.');return flowString(new Date(v).toISOString().slice(0,10))}
  const flowRead=(name,kind)=>{const item=${variableMap}.get(name);if(typeof item==='string')return flowInput(item,kind);if(!item||!['string','synthetic','url','number','boolean','string[]'].includes(item.type)||item.sensitivity==='sensitive')throw Error('Native flow reference unavailable.');return flowInput(item.value,kind)}
  const flowPointer=(text,pointer,kind)=>{if(typeof text!=='string'||text.length>16384)throw Error('Native flow JSON exceeds its bound.');let value;try{value=JSON.parse(text)}catch{throw Error('Invalid native flow JSON.')}for(const key of pointer===''?[]:pointer.slice(1).split('/').map(part=>part.replace(/~1/g,'/').replace(/~0/g,'~'))){if(value===null||typeof value!=='object'||!Object.hasOwn(value,key)||['__proto__','prototype','constructor'].includes(key))throw Error('Native flow JSON path unavailable.');value=value[key]}return flowInput(value,kind)}
  try {
${render(prepared.setup, 'setup')}
${render(prepared.body, 'body')}
  } finally {
${render(prepared.teardown, 'teardown')}
  }
  if(flowCleanupError) throw Error('Native flow teardown failed.')
  if(flowPrimaryError) throw flowPrimaryError
`
}
