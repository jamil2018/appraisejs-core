import ts from 'typescript'
import { z } from 'zod'
import {
  computeStepReferenceHash,
  stepDefinitionContentHash,
  stepDefinitionSchema,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

const sha = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const reference = z.object({ id: z.string(), version: z.string(), definitionHash: sha }).strict()
const reviewedLocator = z.string().regex(/^(?:css=)?(?:[.#][A-Za-z_][A-Za-z0-9_-]*|[a-z][a-z0-9-]*)$/)
const exporter = z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/)
const sourceBlob = z
  .string()
  .min(1)
  .refine(s => Buffer.byteLength(s) <= 65536, 'Reviewed Action source too large')
export const reviewedExtensionSchema = z
  .object({
    action: reference,
    definition: stepDefinitionSchema,
    source: sourceBlob,
    compiledSource: sourceBlob,
    sourceHash: sha,
    compiledHash: sha,
    artifactHash: sha,
    exportName: exporter,
    locatorBindings: z.record(z.string().min(1).max(500), reviewedLocator),
    engine: z.literal('selenium'),
  })
  .strict()
export type SeleniumReviewedExtension = {
  action: { id: string; version: string; definitionHash: string }
  definition: StepDefinition
  source: string
  compiledSource: string
  sourceHash: string
  compiledHash: string
  artifactHash: string
  exportName: string
  locatorBindings: Record<string, string>
  engine: 'playwright' | 'selenium'
}
const allowedTypes = new Set(['string', 'number', 'boolean', 'locator'])
const forbiddenGlobals = new Set([
  'Bun',
  'Deno',
  'eval',
  'EventSource',
  'fetch',
  'Function',
  'global',
  'globalThis',
  'module',
  'process',
  'require',
  'WebAssembly',
  'WebSocket',
  'Worker',
  'XMLHttpRequest',
])

/** Conservative import/export policy for already reviewed source and compiled bytes, not a sandbox or publication authority. */
export function validateSeleniumActionModule(source: string, exportName: string, kind: 'ts' | 'js') {
  const parsed = ts.createSourceFile(
    'handler.' + kind,
    source,
    ts.ScriptTarget.ES2022,
    true,
    kind === 'ts' ? ts.ScriptKind.TS : ts.ScriptKind.JS,
  )
  const syntax = (parsed as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? []
  if (syntax.length) throw new Error('Invalid reviewed Selenium Action syntax')
  let handlers = 0
  const exported = (node: ts.Node) =>
    ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
  const async = (node: ts.Node) =>
    ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)
  for (const node of parsed.statements) {
    if (ts.isImportDeclaration(node)) {
      if (!ts.isStringLiteral(node.moduleSpecifier) || !node.importClause)
        throw new Error('Side-effect or nonliteral imports are not allowed for Selenium Actions')
      const name = node.moduleSpecifier.text
      const clause = node.importClause
      if (clause.isTypeOnly && kind === 'ts' && ['./contract.js', 'selenium-webdriver'].includes(name)) continue
      if (name === 'node:assert/strict') continue
      if (
        name === 'selenium-webdriver' &&
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.every(
          e => (kind === 'ts' && e.isTypeOnly) || ['By', 'Key', 'until'].includes((e.propertyName ?? e.name).text),
        )
      )
        continue
      throw new Error('Unsupported Selenium Action import: ' + name)
    }
    if (kind === 'ts' && (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))) continue
    if (ts.isFunctionDeclaration(node)) {
      if (exported(node)) {
        if (
          node.name?.text !== exportName ||
          !async(node) ||
          !node.body ||
          ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)
        )
          throw new Error('Only the named asynchronous Action handler may be exported')
        handlers++
      }
      continue
    }
    if (
      ts.isVariableStatement(node) &&
      exported(node) &&
      node.declarationList.declarations.length === 1 &&
      node.declarationList.flags & ts.NodeFlags.Const
    ) {
      const declaration = node.declarationList.declarations[0]
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.name.text !== exportName ||
        !declaration.initializer ||
        !(ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) ||
        !async(declaration.initializer)
      )
        throw new Error('Only the named asynchronous Action handler may be exported')
      handlers++
      continue
    }
    if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression) && node.expression.text === 'use strict')
      continue
    throw new Error('Selenium Actions may not run top-level executable code or export other bindings')
  }
  if (handlers !== 1) throw new Error('Exactly one named asynchronous Selenium Action handler is required')
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      throw new Error('Dynamic imports are not allowed in Selenium Action source')
    if (ts.isMetaProperty(node)) throw new Error('import.meta is not allowed in Selenium Action source')
    if (
      ts.isIdentifier(node) &&
      forbiddenGlobals.has(node.text) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    )
      throw new Error('Forbidden Selenium Action global: ' + node.text)
    ts.forEachChild(node, visit)
  }
  visit(parsed)
}

/** Bind the meaning of the reviewed contract, not mutable review/provenance or compiled hashes. */
export function seleniumDraftDefinitionHash(definition: StepDefinition) {
  if (definition.execution.kind !== 'reviewed-extension' || definition.execution.runtime !== 'browser')
    throw new Error('A Selenium Action requires a native browser reviewed-extension binding')
  const { id, version } = definition.identity
  const { extensionId, extensionVersion, exportName, runtime } = definition.execution
  return stepDefinitionContentHash({
    identity: { id, version },
    execution: { extensionId, extensionVersion, exportName, runtime },
    inputs: definition.inputs,
    outputs: definition.outputs,
    capabilities: [...definition.intent.capabilities].sort(),
  })
}

/** Generate review-time native Action types; no reference to Playwright types or runner. */
export function generateSeleniumActionContract(definition: StepDefinition) {
  if (definition.outputs.length || definition.inputs.some(input => !allowedTypes.has(input.type)))
    throw new Error('Native Selenium custom Action inputs or outputs not supported')
  const fields = definition.inputs
    .map(
      input =>
        `  readonly ${JSON.stringify(input.name)}${input.required || input.defaultValue !== undefined ? '' : '?'}: ${input.type === 'locator' ? 'string' : input.type}`,
    )
    .join('\n')
  return [
    "import type { WebDriver, WebElement } from 'selenium-webdriver'",
    'export interface ActionInput {\n' + fields + '\n}',
    'export type ActionOutput = Record<string, never>',
    'export interface ActionContext {',
    "  readonly runtime: 'browser'",
    "  readonly engine: 'selenium'",
    '  readonly driver: WebDriver',
    '  readonly baseUrl: string',
    '  readonly signal: AbortSignal',
    '  resolveLocator(reference: string): Promise<WebElement>',
    '}',
    'export type ActionHandler = (input: ActionInput, context: ActionContext) => Promise<ActionOutput>',
    '',
  ].join('\n')
}

export function seleniumExtensionKey(action: SeleniumReviewedExtension['action']) {
  return JSON.stringify([action.id, action.version, action.definitionHash])
}

/** Root must verify the exact published reviewed/conformance/engine row before supplying this packet. */
export function prepareSeleniumReviewedExtension(value: SeleniumReviewedExtension) {
  const extension = reviewedExtensionSchema.parse(value)
  const { definition, action, sourceHash, compiledHash } = extension
  const binding = definition.execution
  if (
    definition.identity.status !== 'ready' ||
    definition.identity.id !== action.id ||
    definition.identity.version !== action.version ||
    computeStepReferenceHash(definition) !== action.definitionHash ||
    binding.kind !== 'reviewed-extension' ||
    binding.runtime !== 'browser' ||
    binding.exportName !== extension.exportName ||
    binding.sourceHash !== sourceHash ||
    binding.compiledHash !== compiledHash
  )
    throw new Error('Reviewed Selenium Action identity or native binding differs from supplied definition')
  if (
    stepDefinitionContentHash(extension.source) !== sourceHash ||
    stepDefinitionContentHash(extension.compiledSource) !== compiledHash
  )
    throw new Error('Reviewed Selenium Action source hash mismatch')
  if (Object.keys(extension.locatorBindings).some(key => ['__proto__', 'constructor', 'prototype'].includes(key)))
    throw new Error('Invalid reviewed locator reference key')
  validateSeleniumActionModule(extension.source, extension.exportName, 'ts')
  validateSeleniumActionModule(extension.compiledSource, extension.exportName, 'js')
  const contract = generateSeleniumActionContract(definition)
  const directory = 'extensions/' + extension.artifactHash.slice('sha256:'.length)
  const files = [
    { path: directory + '/handler.ts', source: extension.source },
    { path: directory + '/handler.mjs', source: extension.compiledSource },
    { path: directory + '/contract.ts', source: contract },
  ]
  return { extension, files, handlerPath: directory + '/handler.mjs' }
}

/** Resolve only explicitly reviewed scalar/default/locator values; no stored/runtime references. */
export function seleniumReviewedInputs(
  extension: Pick<SeleniumReviewedExtension, 'definition' | 'locatorBindings'>,
  supplied: Record<string, unknown>,
) {
  const definition = extension.definition
  const names = new Set(definition.inputs.map(input => input.name))
  if (Object.keys(supplied).some(name => !names.has(name))) throw new Error('Unknown reviewed Selenium Action input')
  const values: Array<[string, unknown]> = []
  for (const input of definition.inputs) {
    if (!allowedTypes.has(input.type)) throw new Error('Unsupported reviewed Selenium Action input type')
    const value = Object.hasOwn(supplied, input.name) ? supplied[input.name] : input.defaultValue
    if (value === undefined) {
      if (input.required) throw new Error('Missing required reviewed Selenium Action input ' + input.name)
      continue
    }
    const expectedType = input.type === 'locator' ? 'string' : input.type
    if (
      typeof value !== expectedType ||
      (typeof value === 'number' && !Number.isFinite(value)) ||
      (typeof value === 'string' && value.length > 2000)
    )
      throw new Error('Invalid typed Selenium Action input ' + input.name)
    if (input.type === 'locator' && !Object.hasOwn(extension.locatorBindings, String(value)))
      throw new Error('Unknown reviewed locator binding ' + String(value))
    const constraints = input.constraints
    if (
      (constraints?.minimum !== undefined && typeof value === 'number' && value < constraints.minimum) ||
      (constraints?.maximum !== undefined && typeof value === 'number' && value > constraints.maximum) ||
      (constraints?.values && !constraints.values.some(candidate => candidate === value)) ||
      (constraints?.pattern !== undefined && typeof value === 'string' && !new RegExp(constraints.pattern).test(value))
    )
      throw new Error('Reviewed Selenium Action input violates constraints ' + input.name)
    values.push([input.name, value])
  }
  return Object.fromEntries(values)
}

/** Exact compiled module loaded by native spec; the engine's typed Action input is already reviewed. */
export const seleniumCustomActionRuntime = `
async function runReviewedAction(handler, inputs, context, bindings, signal) {
  if(typeof handler !== 'function') throw new Error('Reviewed Selenium handler export missing')
  signal.throwIfAborted()
  const resolveLocator = async reference => {
    signal.throwIfAborted()
    if(typeof reference !== 'string' || !Object.hasOwn(bindings,reference)) throw new Error('Unknown reviewed Selenium locator reference')
    const selector=bindings[reference].replace(/^css=/,'')
    const elements=await context.driver.findElements(By.css(selector))
    if(elements.length!==1)throw new Error('Reviewed Selenium locator must match exactly one element')
    return elements[0]
  }
  const output=await handler(Object.freeze(inputs),Object.freeze({runtime:'browser',engine:'selenium',driver:context.driver,baseUrl:context.baseURL,resolveLocator,signal}))
  if(!output||Object.getPrototypeOf(output)!==Object.prototype||Reflect.ownKeys(output).length!==0)throw new Error('Reviewed Selenium Action must return an empty output object')
}
module.exports.runReviewedAction=runReviewedAction
`
