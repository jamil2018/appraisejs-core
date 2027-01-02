import { createHash } from 'node:crypto'
import ts from 'typescript'
import {
  computeStepReferenceHash,
  stepDefinitionContentHash,
  stepDefinitionSchema,
  validateStepInvocationInputs,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import type { PlaywrightActionIdentity, PlaywrightArtifactStep } from './playwright'

/**
 * Internal preparation-only input. The caller must obtain this from a verified,
 * published, non-revoked reviewed extension row and its exact Step Definition
 * publication receipt, not accept it directly from an external request.
 * Hash checks below preserve bytes/binding; they are not review authorization.
 */
export type ReviewedPlaywrightExtension = {
  engine: 'playwright' | 'selenium'
  action: PlaywrightActionIdentity
  definition: StepDefinition
  source: string
  compiledSource: string
  sourceHash: string
  compiledHash: string
  artifactHash: string
  exportName: string
  locatorBindings: Record<string, string>
}

const hashPattern = /^sha256:[a-f0-9]{64}$/
const rawHash = (source: string) => 'sha256:' + createHash('sha256').update(source).digest('hex')
const verifiedHash = (source: string, hash: string) =>
  hashPattern.test(hash) && (stepDefinitionContentHash(source) === hash || rawHash(source) === hash)
const identity = (action: PlaywrightActionIdentity) =>
  JSON.stringify([action.id, action.version, action.definitionHash])

function validateRuntimeImports(compiled: string) {
  // No transpilation: reviewed JS is parsed only to reject unsupported runtime
  // imports. The publication service remains the owner of full static policy.
  const file = ts.createSourceFile('handler.mjs', compiled, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      if (
        !ts.isStringLiteral(node.moduleSpecifier) ||
        node.moduleSpecifier.text !== '@playwright/test' ||
        !clause ||
        clause.name ||
        !clause.namedBindings ||
        !ts.isNamedImports(clause.namedBindings) ||
        clause.namedBindings.elements.some(element => (element.propertyName ?? element.name).text !== 'expect')
      )
        throw Error('Reviewed native extension requires an unsupported dependency.')
    }
    if (
      (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    )
      throw Error('Reviewed native extension cannot load another module.')
    ts.forEachChild(node, visit)
  }
  visit(file)
}

export function indexReviewedPlaywrightExtensions(values: ReviewedPlaywrightExtension[] = []) {
  if (values.length > 128) throw Error('Too many reviewed native extensions.')
  const indexed = new Map<string, ReviewedPlaywrightExtension>()
  for (const extension of values) {
    const definition = stepDefinitionSchema.parse(extension.definition)
    const execution = definition.execution
    if (
      extension.engine !== 'playwright' ||
      definition.identity.status !== 'ready' ||
      definition.identity.id !== extension.action.id ||
      definition.identity.version !== extension.action.version ||
      computeStepReferenceHash(definition) !== extension.action.definitionHash ||
      execution.kind !== 'reviewed-extension' ||
      execution.runtime !== 'browser' ||
      execution.exportName !== extension.exportName ||
      execution.sourceHash !== extension.sourceHash ||
      execution.compiledHash !== extension.compiledHash ||
      !hashPattern.test(extension.artifactHash) ||
      typeof extension.source !== 'string' ||
      typeof extension.compiledSource !== 'string' ||
      !extension.source.length ||
      !extension.compiledSource.length ||
      extension.source.length > 262144 ||
      extension.compiledSource.length > 262144 ||
      !verifiedHash(extension.source, extension.sourceHash) ||
      !verifiedHash(extension.compiledSource, extension.compiledHash) ||
      definition.outputs.length
    )
      throw Error('Reviewed browser extension identity, source binding, or output contract is unsupported.')
    if (definition.inputs.some(input => !['string', 'number', 'boolean', 'json', 'locator'].includes(input.type)))
      throw Error('Reviewed browser extension requires unsupported deferred inputs.')
    if (indexed.has(identity(extension.action))) throw Error('Duplicate reviewed extension Action identity.')
    validateRuntimeImports(extension.compiledSource)
    indexed.set(identity(extension.action), { ...extension, definition })
  }
  return indexed
}

export function prepareReviewedPlaywrightInvocation(
  index: ReturnType<typeof indexReviewedPlaywrightExtensions>,
  step: PlaywrightArtifactStep,
) {
  if (!step.reviewedExtension || step.operationId !== step.action.id)
    throw Error('Reviewed native step does not identify its Action.')
  const extension = index.get(identity(step.action))
  if (!extension) throw Error('No exact reviewed browser extension for this Action.')
  const supplied = validateStepInvocationInputs(extension.definition, step.inputs)
  const locators = new Map<string, string>()
  for (const input of extension.definition.inputs) {
    const value = supplied[input.name]
    if (value === undefined) continue
    // No stored/environment/artifact references or object expressions admitted
    // until their preparation and output custody contracts exist.
    const scalar =
      (typeof value === 'string' && value.length <= 16384) ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    if (
      !scalar &&
      !(
        Array.isArray(value) &&
        value.length <= 100 &&
        value.every(item => typeof item === 'string' && item.length <= 2000)
      )
    )
      throw Error('Reviewed browser extension input is not an admitted native literal.')
    if (input.type === 'locator') {
      if (typeof value !== 'string' || !Object.hasOwn(extension.locatorBindings, value))
        throw Error('Reviewed browser extension locator has no approved binding.')
      const selector = extension.locatorBindings[value]
      if (typeof selector !== 'string' || !selector.length || selector.length > 2000)
        throw Error('Reviewed browser extension locator binding is invalid.')
      locators.set(value, selector)
    }
  }
  const key = extension.artifactHash.slice('sha256:'.length)
  return {
    name: 'reviewed_' + key,
    // Paths/names are derived exclusively from hash and reviewed export name.
    body: `const loaded = await import('./extensions/${key}/handler.mjs')
  const handler = loaded[${JSON.stringify(extension.exportName)}]
  if (typeof handler !== 'function') throw Error('Reviewed extension export is unavailable.')
  const bindings = new Map(locatorBindings)
  const controller = new AbortController()
  const abort = () => controller.abort()
  page.once('close', abort)
  try {
    if (page.isClosed()) abort()
    if (controller.signal.aborted) throw Error('The reviewed page is closed.')
    await handler(input, {
      runtime: 'browser', page, baseUrl: baseURL, signal: controller.signal,
      resolveLocator(reference) {
        if (!bindings.has(reference) || controller.signal.aborted)
          throw Error('The requested locator is not bound to this reviewed Action.')
        return page.locator(bindings.get(reference))
      },
    })
  } finally { page.off('close', abort) }`,
    files: [
      { path: `extensions/${key}/handler.mjs`, source: extension.compiledSource },
      { path: `extensions/${key}/handler.ts`, source: extension.source },
    ],
    inputs: supplied,
    locatorBindings: [...locators.entries()],
  }
}
