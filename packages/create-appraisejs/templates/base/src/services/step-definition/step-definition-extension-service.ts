import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { z } from 'zod'

import type { PrismaClient } from '@prisma/client'
import {
  canonicalStepDefinitionJson,
  stepDefinitionContentHash,
  stepDefinitionSchema,
  stepValueSchema,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import {
  generateStepDefinitionContract,
  generateStepDefinitionHandlerBoilerplate,
} from '../../../packages/cucumber-runtime/src/step-definitions/artifact-contract.ts'
import { actionChatEntrySchema, type ActionChatEntry } from '@/lib/step-definition/action-chat'
import { ServiceError } from '@/services/shared/errors'
import { runActionExample } from './action-runner'
import type { ActionEditor, ActionEditorChanges } from '@/types/action-editor'
import { linkEditor, readEditorLink, readLinkedHandler, unlinkEditor } from './action-editor-link'
import { findActionEditors, openInEditor } from './action-editors'
import {
  actionTryAddress,
  readActionPage,
  tryOnPage,
  type ActionTryOptions,
  type ActionTryPage,
  type ActionTryResult,
} from './action-try'
import { checkHandlerTypes } from './step-handler-compiler'
import {
  generateSeleniumActionContract,
  seleniumDraftDefinitionHash,
  validateSeleniumActionModule,
} from '@/lib/engine-native/selenium-custom-action'
import { tryOnSeleniumPage } from './action-selenium-try'

const MAX_SOURCE_BYTES = 65_536
const EXAMPLE_TIMEOUT_MS = 1_000
const CHAT_FILE = 'chat.json'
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

const stepDefinitionArtifactInputSchema = z.object({
  automationFramework: z.enum(['PLAYWRIGHT', 'SELENIUM']).optional(),
  handlerSource: z
    .string()
    .min(1)
    .refine(value => Buffer.byteLength(value) <= MAX_SOURCE_BYTES, 'Source is too large.'),
  examples: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        inputs: z.record(z.string(), z.unknown()),
        expected: z.record(z.string().regex(/^[a-z][a-zA-Z0-9-]*$/), stepValueSchema).optional(),
      }),
    )
    .max(20),
})

const runtimeCapabilityImports: Record<string, readonly string[]> = {
  browser: ['@playwright/test'],
  api: [],
  node: [],
  database: [],
}

export { generateStepDefinitionContract, generateStepDefinitionHandlerBoilerplate }

/** Playwright's other exports can open browsers and files. Imports used only as types are gone from compiled code. */
function playwrightImportIssues(compiledSource: string) {
  const file = ts.createSourceFile('handler.mjs', compiledSource, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS)
  const allowed = file.statements.filter(ts.isImportDeclaration).every(statement => {
    if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== '@playwright/test')
      return true
    const bindings = statement.importClause?.namedBindings
    if (!bindings || statement.importClause?.name || !ts.isNamedImports(bindings)) return false
    return bindings.elements.every(element => (element.propertyName ?? element.name).text === 'expect')
  })
  return allowed
    ? []
    : ['Only expect and types can be imported from "@playwright/test". Use the page the action is given.']
}

function inspectSource(source: string, runtime: string) {
  const sourceFile = ts.createSourceFile('handler.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const issues: string[] = []
  const allowedImports = new Set(['./contract.js', ...(runtimeCapabilityImports[runtime] ?? [])])
  const line = (node: ts.Node) =>
    `Line ${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}: `
  const importIssue = (node: ts.Node) => {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node))) return null
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) return null
    return allowedImports.has(node.moduleSpecifier.text)
      ? null
      : `${line(node)}Import "${node.moduleSpecifier.text}" is not allowed by the declared runtime.`
  }
  const globalIssue = (node: ts.Node) => {
    if (!ts.isIdentifier(node) || !forbiddenGlobals.has(node.text)) return null
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return null
    return `${line(node)}Global "${node.text}" is not allowed.`
  }
  const inspectNode = (node: ts.Node) =>
    [
      importIssue(node),
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
        ? `${line(node)}Dynamic imports are not allowed.`
        : null,
      ts.isMetaProperty(node) ? `${line(node)}import.meta is not allowed.` : null,
      globalIssue(node),
    ].filter((issue): issue is string => Boolean(issue))
  const visit = (node: ts.Node) => {
    issues.push(...inspectNode(node))
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return { sourceFile, issues: [...new Set(issues)] }
}

function compileSource(source: string, runtime: string, contract: string) {
  const inspected = inspectSource(source, runtime)
  if (inspected.issues.length) return { compiledSource: null, diagnostics: inspected.issues }
  const result = ts.transpileModule(source, {
    fileName: 'handler.ts',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      isolatedModules: true,
      sourceMap: false,
    },
  })
  const diagnostics = (result.diagnostics ?? [])
    .filter(item => item.category === ts.DiagnosticCategory.Error)
    .map(item => {
      const message = ts.flattenDiagnosticMessageText(item.messageText, '\n')
      if (item.start === undefined) return message
      return `Line ${inspected.sourceFile.getLineAndCharacterOfPosition(item.start).line + 1}: ${message}`
    })
  if (!diagnostics.length) diagnostics.push(...playwrightImportIssues(result.outputText))
  if (!diagnostics.length) diagnostics.push(...checkHandlerTypes(source, contract, runtime === 'browser'))
  return { compiledSource: diagnostics.length ? null : result.outputText, diagnostics }
}

function isUntouchedHandlerScaffold(source: string, definition: StepDefinition) {
  const normalize = (value: string) => value.replaceAll('\r\n', '\n').trim()
  return normalize(source) === normalize(generateStepDefinitionHandlerBoilerplate(definition))
}

function artifactManifest(
  definition: StepDefinition,
  sourceHash: string,
  contractHash: string,
  engine?: 'SELENIUM' | 'PLAYWRIGHT' | null,
) {
  if (definition.execution.kind !== 'reviewed-extension')
    throw new ServiceError('A reviewed-extension binding is required.', 'VALIDATION')
  return {
    schemaVersion: '1',
    extension: { id: definition.execution.extensionId, version: definition.execution.extensionVersion },
    exportName: definition.execution.exportName,
    runtime: definition.execution.runtime,
    ...(engine === 'SELENIUM'
      ? { automationFramework: engine, definitionContractHash: seleniumDraftDefinitionHash(definition) }
      : {}),
    capabilities: [...definition.intent.capabilities].sort(),
    sourceHash,
    contractHash,
  }
}

function containedDraftDirectory(root: string, draftId: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(draftId)) throw new ServiceError('Draft ID is not safe for staging.', 'VALIDATION')
  const directory = path.resolve(root, draftId)
  const containedRoot = `${path.resolve(root)}${path.sep}`
  if (!directory.startsWith(containedRoot)) throw new ServiceError('Draft staging path escaped its root.', 'VALIDATION')
  return directory
}

async function stageArtifact(root: string, draftId: string, files: Record<string, string>) {
  const directory = containedDraftDirectory(root, draftId)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await Promise.all(
    Object.entries(files).map(([name, contents]) => writeFile(path.join(directory, name), contents, { mode: 0o600 })),
  )
  return directory
}

function matchesOutputType(value: unknown, type: StepDefinition['outputs'][number]['type']) {
  if (type === 'json') return value !== undefined
  if (type === 'number') return typeof value === 'number'
  if (type === 'boolean') return typeof value === 'boolean'
  return typeof value === 'string'
}

type CompileResult = ReturnType<typeof compileSource>
type DraftExample = z.infer<typeof stepDefinitionArtifactInputSchema>['examples'][number]
type ExampleResult = { name: string; passed: boolean; error?: string }
/** Where to try an action that uses the page: an environment of the project and a page on it. */
export type ActionTryTarget = { projectId: string; environmentId: string; path: string }
type ActionTryReport = Omit<ActionTryResult, 'ok'> & {
  passed: boolean
  comparisons?: ReturnType<typeof compareOutputs>
}

function displayValue(value: unknown) {
  return value === undefined ? 'Missing' : JSON.stringify(value)
}

function compareOutputs(definition: StepDefinition, output: unknown, expected: Record<string, unknown>) {
  return definition.outputs.map(({ name, type }) => {
    const actual =
      output && typeof output === 'object' && Object.hasOwn(output, name)
        ? (output as Record<string, unknown>)[name]
        : undefined
    const wanted = Object.hasOwn(expected, name) ? expected[name] : undefined
    return {
      name,
      expected: displayValue(wanted),
      actual: displayValue(actual),
      passed: wanted !== undefined && matchesOutputType(actual, type) && isDeepStrictEqual(actual, wanted),
    }
  })
}

function conformanceEvidence(
  result: CompileResult,
  examples: DraftExample[],
  exampleResults: ExampleResult[],
  page: ActionTryPage | null,
) {
  const hasExamples = examples.length > 0
  const examplesPassed = exampleResults.length === examples.length && exampleResults.every(example => example.passed)
  return {
    passed: Boolean(result.compiledSource) && hasExamples && examplesPassed,
    checks: [
      { id: 'static-policy', passed: result.diagnostics.length === 0 },
      { id: 'typescript-compile', passed: Boolean(result.compiledSource) },
      { id: 'explicit-examples', passed: hasExamples },
      {
        id: 'behavioral-examples',
        passed: Boolean(result.compiledSource) && hasExamples && examplesPassed,
        examples: exampleResults,
        ...(page ? { triedOn: { environment: page.environmentName, url: page.url } } : {}),
      },
    ],
  }
}

/** Without a page, an action that uses one can only have its code checked. */
function compileHandler(source: string, definition: StepDefinition, runtime: Parameters<typeof compileSource>[1]) {
  if (!isUntouchedHandlerScaffold(source, definition))
    return compileSource(source, runtime, generateStepDefinitionContract(definition))
  return {
    compiledSource: null,
    diagnostics: ['Replace the generated handler placeholder with an implementation before running conformance.'],
  }
}

function compileSeleniumHandler(source: string, definition: StepDefinition, exportName: string): CompileResult {
  try {
    validateSeleniumActionModule(source, exportName, 'ts')
    const contract = generateSeleniumActionContract(definition)
    const result = ts.transpileModule(source, {
      fileName: 'handler.ts',
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        isolatedModules: true,
      },
    })
    const diagnostics = (result.diagnostics ?? [])
      .filter(d => d.category === ts.DiagnosticCategory.Error)
      .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
    validateSeleniumActionModule(result.outputText, exportName, 'js')
    const compiled = ts.createSourceFile(
      'handler.mjs',
      result.outputText,
      ts.ScriptTarget.ES2022,
      false,
      ts.ScriptKind.JS,
    )
    if (
      compiled.statements.some(
        node =>
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text !== 'node:assert/strict',
      )
    )
      diagnostics.push(
        'The isolated Selenium trial allows only node:assert/strict at runtime. Use the injected driver and resolveLocator.',
      )
    diagnostics.push(...checkHandlerTypes(source, contract, 'selenium'))
    return { compiledSource: diagnostics.length ? null : result.outputText, diagnostics }
  } catch (error) {
    return { compiledSource: null, diagnostics: [error instanceof Error ? error.message : String(error)] }
  }
}

async function executeExamples(
  compiledSource: string | null,
  handlerSource: string,
  definition: StepDefinition,
  examples: DraftExample[],
  page: ActionTryPage | null,
  signal?: AbortSignal,
  options?: ActionTryOptions,
): Promise<ActionTryReport[]> {
  if (!compiledSource || definition.execution.kind !== 'reviewed-extension') return []
  const { runtime } = definition.execution
  if (runtime === 'browser' && !page) return []
  const runnable = { compiledSource, handlerSource, runtime }
  const results = page
    ? await tryOnPage(page, runnable, examples, signal, options)
    : await Promise.all(
        examples.map(async ({ name, inputs }) => {
          const started = Date.now()
          const result = await runActionExample({ ...runnable, inputs, timeoutMs: EXAMPLE_TIMEOUT_MS, signal })
          return { ...result, name, durationMs: Date.now() - started }
        }),
      )
  return results.map(({ ok, ...result }, index) => {
    const expected = examples[index]?.expected
    if (ok && expected) {
      const comparisons = compareOutputs(definition, result.output, expected)
      const passed = comparisons.length === Object.keys(expected).length && comparisons.every(item => item.passed)
      return {
        ...result,
        passed,
        comparisons,
        ...(passed ? {} : { error: 'The return value did not match the expected result.' }),
      }
    }
    const passed = ok && matchesContract(definition, result.output)
    return { ...result, passed, ...(ok && !passed ? { error: 'Output does not match the contract.' } : {}) }
  })
}

type ArtifactVersion = { sourceHash: string; examplesJson: string }
function assertCurrentArtifact(previous: ArtifactVersion | null, expectedArtifact?: ArtifactVersion | null) {
  if (
    expectedArtifact !== undefined &&
    (previous?.sourceHash !== expectedArtifact?.sourceHash || previous?.examplesJson !== expectedArtifact?.examplesJson)
  )
    throw new ServiceError('Action code or tests changed elsewhere. Reopen the draft before saving.', 'CONFLICT')
}
function matchesContract(definition: StepDefinition, value: unknown) {
  const output = value as Record<string, unknown> | null
  return definition.outputs.every(item => matchesOutputType(output?.[item.name], item.type))
}
export class StepDefinitionExtensionService {
  constructor(
    private readonly database: PrismaClient,
    private readonly stagingRoot = path.join(process.cwd(), '.appraise', 'step-definitions', 'drafts'),
  ) {}

  private async linkedSource(draftId: string) {
    return readLinkedHandler(containedDraftDirectory(this.stagingRoot, draftId))
  }

  /**
   * Stores the code and examples, and clears every earlier check. While the draft is open in VS Code or Cursor, the
   * file on disk is the latest code, so it is saved instead of the code passed in. Use the code in the result.
   */
  async saveDraftArtifact(
    draftId: string,
    expectedRevision: number,
    value: unknown,
    options: { expectedArtifact?: ArtifactVersion | null; editorSave?: boolean } = {},
  ) {
    const { expectedArtifact, editorSave } = options
    const draft = await this.database.stepDefinitionDraft.findUnique({
      where: { id: draftId },
      include: { artifact: true },
    })
    const linkedSource = await this.linkedSource(draftId)
    const input = stepDefinitionArtifactInputSchema.parse(
      linkedSource === null ? value : { ...(value as object), handlerSource: linkedSource },
    )
    if (!draft) throw new ServiceError(`Action draft ${draftId} was not found.`, 'NOT_FOUND')
    if (draft.revision !== expectedRevision)
      throw new ServiceError(`Action draft ${draftId} revision is stale.`, 'CONFLICT')
    const definition = stepDefinitionSchema.parse(JSON.parse(draft.draftJson))
    const previous = draft.artifact
    assertCurrentArtifact(previous, expectedArtifact)
    const browser = definition.execution.kind === 'reviewed-extension' && definition.execution.runtime === 'browser'
    const engine = browser ? (input.automationFramework ?? previous?.automationFramework ?? 'PLAYWRIGHT') : null
    if (previous?.automationFramework && previous.automationFramework !== engine)
      throw new ServiceError(
        'An Action draft cannot silently change its reviewed engine. Create a new draft instead.',
        'CONFLICT',
      )
    if (!browser && input.automationFramework)
      throw new ServiceError('Only browser Actions have a browser engine.', 'VALIDATION')
    const contractSource =
      engine === 'SELENIUM' ? generateSeleniumActionContract(definition) : generateStepDefinitionContract(definition)
    const sourceHash = stepDefinitionContentHash(input.handlerSource)
    const manifest = artifactManifest(definition, sourceHash, stepDefinitionContentHash(contractSource), engine)
    // Claim this exact revision and artifact before touching either the database or the editor files.
    return this.database.$transaction(async tx => {
      const claim = await tx.stepDefinitionDraft.updateMany({
        where: {
          id: draftId,
          revision: expectedRevision,
          artifact: {
            is: previous
              ? { sourceHash: previous.sourceHash, examplesJson: previous.examplesJson, updatedAt: previous.updatedAt }
              : null,
          },
        },
        // A later editor save must present the revision returned by this save, even for code-only edits.
        data: { updatedAt: new Date(), ...(editorSave && { revision: { increment: 1 } }) },
      })
      if (!claim.count)
        throw new ServiceError('Action code or tests changed elsewhere. Reopen the draft before saving.', 'CONFLICT')
      const saved = await tx.stepDefinitionDraftArtifact.upsert({
        where: { draftId },
        create: {
          draftId,
          automationFramework: engine,
          contractSource,
          handlerSource: input.handlerSource,
          examplesJson: canonicalStepDefinitionJson(input.examples),
          manifestJson: canonicalStepDefinitionJson(manifest),
          sourceHash,
        },
        update: {
          automationFramework: engine,
          contractSource,
          handlerSource: input.handlerSource,
          examplesJson: canonicalStepDefinitionJson(input.examples),
          manifestJson: canonicalStepDefinitionJson(manifest),
          sourceHash,
          compiledSource: null,
          compiledHash: null,
          diagnosticsJson: null,
          conformanceJson: null,
          conformanceHash: null,
          reviewedArtifactHash: null,
        },
      })
      await stageArtifact(this.stagingRoot, draftId, {
        'definition.json': canonicalStepDefinitionJson(definition),
        'contract.ts': contractSource,
        // Writing it back could undo a save made in the other editor a moment ago.
        ...(linkedSource === null ? { 'handler.ts': input.handlerSource } : {}),
        'examples.json': canonicalStepDefinitionJson(input.examples),
        'manifest.json': canonicalStepDefinitionJson(manifest),
      })
      return editorSave ? { ...saved, revision: expectedRevision + 1 } : saved
    })
  }

  /** Opens the saved draft's folder in an installed editor. From then on the file there is the draft's code. */
  async openDraftInEditor(draftId: string, editorId: ActionEditor['id']): Promise<ActionEditor> {
    const editor = findActionEditors().find(item => item.id === editorId)
    if (!editor) throw new ServiceError('That editor isn’t installed on this computer any more.', 'NOT_FOUND')
    const artifact = await this.database.stepDefinitionDraftArtifact.findUnique({ where: { draftId } })
    if (!artifact) throw new ServiceError('Save the draft before you open its code.', 'VALIDATION')
    const directory = containedDraftDirectory(this.stagingRoot, draftId)
    const before = await readEditorLink(directory)
    if ((await readLinkedHandler(directory)) === null)
      await stageArtifact(this.stagingRoot, draftId, {
        'contract.ts': artifact.contractSource,
        'handler.ts': artifact.handlerSource,
      })
    const opened = { id: editor.id, name: editor.name }
    await linkEditor(directory, opened)
    if (await openInEditor(editor, directory, path.join(directory, 'handler.ts'))) return opened
    await (before ? linkEditor(directory, before) : unlinkEditor(directory))
    throw new ServiceError(`${editor.name} didn’t open. Open it once yourself, then try again.`, 'CONFLICT')
  }

  /** Reads what was saved in the other editor. It changes nothing: the page brings it in with a normal save. */
  async readEditorChanges(draftId: string): Promise<ActionEditorChanges> {
    const editor = await readEditorLink(containedDraftDirectory(this.stagingRoot, draftId))
    const source = editor && (await this.linkedSource(draftId))
    if (!source) return { editor, handlerSource: null }
    const artifact = await this.database.stepDefinitionDraftArtifact.findUnique({
      where: { draftId },
      select: { sourceHash: true },
    })
    return { editor, handlerSource: artifact?.sourceHash === stepDefinitionContentHash(source) ? null : source }
  }

  /** Later saves in the other editor no longer change the draft. */
  async closeDraftEditor(draftId: string) {
    await unlinkEditor(containedDraftDirectory(this.stagingRoot, draftId))
  }

  /** Checks the code. Also runs the examples, unless the action uses the page: those run in tryDraftArtifact. */
  async compileDraftArtifact(draftId: string, expectedRevision: number, signal?: AbortSignal) {
    const checked = await this.checkDraftArtifact(draftId, expectedRevision, null, signal)
    return { ...checked, tries: undefined }
  }

  /**
   * "Try it": checks the code and runs every example, on a real page when the action uses one. A passing try is what
   * makes the draft ready for a person to review. The action's clicks and typing are real, so what it changes in the
   * app under test stays changed. See docs/reusable-playwright-step-definitions.md for what untried code can reach.
   */
  async tryDraftArtifact(
    draftId: string,
    expectedRevision: number,
    target: ActionTryTarget | null,
    signal?: AbortSignal,
    options?: ActionTryOptions,
  ) {
    return this.checkDraftArtifact(draftId, expectedRevision, target ?? 'missing', signal, options)
  }

  /** What a signed-out visitor sees on a page, for the agent to write against. */
  async readPage(target: ActionTryTarget, signal?: AbortSignal) {
    return readActionPage(await this.tryPage(target), signal)
  }

  /** The chat that made the draft, or null when it wasn't made in one. */
  async readDraftChat(draftId: string): Promise<ActionChatEntry[] | null> {
    const file = path.join(containedDraftDirectory(this.stagingRoot, draftId), CHAT_FILE)
    const saved = await readFile(file, 'utf8').catch(() => null)
    if (saved === null) return null
    try {
      return z.array(actionChatEntrySchema).parse(JSON.parse(saved))
    } catch {
      return null
    }
  }

  async saveDraftChat(draftId: string, entries: readonly ActionChatEntry[]) {
    await stageArtifact(this.stagingRoot, draftId, { [CHAT_FILE]: JSON.stringify(entries) })
  }

  private async chosenPage(target: ActionTryTarget | 'missing' | null) {
    if (target === 'missing')
      throw new ServiceError('Choose an environment and a page to try the action on.', 'VALIDATION')
    return target && this.tryPage(target)
  }

  private async tryPage(target: ActionTryTarget): Promise<ActionTryPage> {
    const environment = await this.database.environment.findFirst({
      where: { id: target.environmentId, targetProjectId: target.projectId, archivedAt: null },
      select: { name: true, baseUrl: true },
    })
    if (!environment) throw new ServiceError('Choose an environment of this project to try the action on.', 'NOT_FOUND')
    const locators = await this.database.locator.findMany({
      where: { targetProjectId: target.projectId, archivedAt: null },
      select: { id: true, name: true, value: true },
    })
    return {
      environmentName: environment.name,
      baseUrl: environment.baseUrl,
      url: actionTryAddress(environment.baseUrl, target.path),
      selectors: Object.fromEntries([
        ...locators.map(locator => [locator.name, locator.value]),
        ...locators.map(locator => [locator.id, locator.value]),
      ]),
    }
  }

  private async savedDraftArtifact(draftId: string, expectedRevision: number) {
    const artifact = await this.database.stepDefinitionDraftArtifact.findUnique({
      where: { draftId },
      include: { draft: true },
    })
    if (!artifact) throw new ServiceError('Handler source has not been saved.', 'VALIDATION')
    if (artifact.draft.revision !== expectedRevision)
      throw new ServiceError(`Action draft ${draftId} revision is stale.`, 'CONFLICT')
    const definition = stepDefinitionSchema.parse(JSON.parse(artifact.draft.draftJson))
    const { execution } = definition
    if (execution.kind !== 'reviewed-extension')
      throw new ServiceError('A reviewed-extension binding is required.', 'VALIDATION')
    return { artifact, definition, execution }
  }

  private async checkDraftArtifact(
    draftId: string,
    expectedRevision: number,
    target: ActionTryTarget | 'missing' | null,
    signal?: AbortSignal,
    options?: ActionTryOptions,
  ) {
    const { artifact, definition, execution } = await this.savedDraftArtifact(draftId, expectedRevision)
    const selenium = artifact.automationFramework === 'SELENIUM'
    if (selenium) {
      try {
        const manifest = JSON.parse(artifact.manifestJson)
        if (
          manifest.definitionContractHash !== seleniumDraftDefinitionHash(definition) ||
          manifest.automationFramework !== 'SELENIUM' ||
          artifact.contractSource !== generateSeleniumActionContract(definition) ||
          stepDefinitionContentHash(artifact.handlerSource) !== artifact.sourceHash ||
          artifact.manifestJson !==
            canonicalStepDefinitionJson(
              artifactManifest(
                definition,
                artifact.sourceHash,
                stepDefinitionContentHash(artifact.contractSource),
                'SELENIUM',
              ),
            )
        )
          throw new Error('Selenium Action contract changed')
      } catch {
        throw new ServiceError(
          'The Selenium Action definition or source changed. Save the draft and try it again.',
          'CONFLICT',
        )
      }
    }
    const page = execution.runtime === 'browser' ? await this.chosenPage(target) : null
    if (page && target && target !== 'missing') {
      const project = await this.database.targetProject.findUniqueOrThrow({
        where: { id: target.projectId },
        select: { automationFramework: true },
      })
      if (selenium ? project.automationFramework !== 'SELENIUM' : project.automationFramework === 'SELENIUM')
        throw new ServiceError('The selected project engine does not match this Action draft.', 'CONFLICT')
    }
    if (selenium && options?.holdChanges)
      throw new ServiceError(
        'Automatic Selenium trials with held writes are not supported. Use the manual trial with an approved test environment.',
        'VALIDATION',
      )
    const result = selenium
      ? compileSeleniumHandler(artifact.handlerSource, definition, execution.exportName)
      : compileHandler(artifact.handlerSource, definition, execution.runtime)
    const compiledHash = result.compiledSource ? stepDefinitionContentHash(result.compiledSource) : null
    const examples = JSON.parse(artifact.examplesJson) as DraftExample[]
    const nativeTries =
      selenium && page && result.compiledSource
        ? await tryOnSeleniumPage(
            page,
            { compiledSource: result.compiledSource, definition, exportName: execution.exportName },
            examples,
            signal,
          )
        : []
    const tries: ActionTryReport[] = selenium
      ? nativeTries.map(({ ok, ...item }) => ({ ...item, passed: ok }))
      : await executeExamples(
          result.compiledSource,
          artifact.handlerSource,
          definition,
          examples,
          page,
          signal,
          options,
        )
    // A try the person stopped says nothing about the code.
    if (page && signal?.aborted) throw new ServiceError('Trying the action was stopped.', 'CONFLICT')
    const exampleResults = tries.map(({ name, passed, error }) => ({ name, passed, ...(error ? { error } : {}) }))
    const baseConformance = conformanceEvidence(result, examples, exampleResults, page)
    const conformance = selenium
      ? {
          ...baseConformance,
          automationFramework: 'SELENIUM',
          trial: 'native-webdriver-isolated-v1',
          definitionContractHash: seleniumDraftDefinitionHash(definition),
          sourceHash: artifact.sourceHash,
          compiledHash,
        }
      : baseConformance
    const conformanceHash = stepDefinitionContentHash(conformance)
    const { sourceHash, examplesJson } = artifact
    const revision = await this.database.$transaction(async transaction => {
      // A try can take a while. If the code, the examples or the draft changed meanwhile, its result is about old code.
      const current = await transaction.stepDefinitionDraftArtifact.updateMany({
        where: {
          draftId,
          sourceHash,
          examplesJson,
          automationFramework: artifact.automationFramework,
          manifestJson: artifact.manifestJson,
          draft: { revision: expectedRevision },
        },
        data: {
          compiledSource: result.compiledSource,
          compiledHash,
          diagnosticsJson: canonicalStepDefinitionJson(result.diagnostics),
          conformanceJson: canonicalStepDefinitionJson(conformance),
          conformanceHash,
        },
      })
      if (current.count !== 1)
        throw new ServiceError('The draft changed while it was being checked. Check it again.', 'CONFLICT')
      if (!compiledHash) return expectedRevision
      const boundDefinition = { ...definition, execution: { ...execution, sourceHash, compiledHash } }
      await transaction.stepDefinitionDraft.update({
        where: { id: draftId },
        data: {
          draftJson: canonicalStepDefinitionJson(boundDefinition),
          draftHash: stepDefinitionContentHash(boundDefinition),
          revision: { increment: 1 },
          validationReportJson: null,
          reviewedDraftHash: null,
          reviewedBy: null,
          reviewedAt: null,
        },
      })
      return expectedRevision + 1
    })
    if (result.compiledSource) await stageArtifact(this.stagingRoot, draftId, { 'handler.mjs': result.compiledSource })
    const updated = await this.database.stepDefinitionDraftArtifact.findUniqueOrThrow({ where: { draftId } })
    return { ...updated, revision, diagnostics: result.diagnostics, conformance, tries }
  }

  async readDraftArtifact(draftId: string) {
    const artifact = await this.database.stepDefinitionDraftArtifact.findUnique({ where: { draftId } })
    if (!artifact) return null
    return {
      ...artifact,
      examples: JSON.parse(artifact.examplesJson),
      manifest: JSON.parse(artifact.manifestJson),
      diagnostics: artifact.diagnosticsJson ? JSON.parse(artifact.diagnosticsJson) : [],
      conformance: artifact.conformanceJson ? JSON.parse(artifact.conformanceJson) : null,
    }
  }

  async revokeReviewedExtension(input: { id: string; version: string; revokedBy: string; reason: string }) {
    const { id, version } = input
    const revokedBy = z.string().trim().min(1).max(200).parse(input.revokedBy)
    const reason = z.string().trim().min(1).max(2_000).parse(input.reason)
    const updated = await this.database.stepReviewedExtension.updateMany({
      where: { id, version, revokedAt: null },
      data: { revokedAt: new Date(), revokedBy, revocationReason: reason },
    })
    if (updated.count === 0)
      throw new ServiceError('Reviewed extension was not found or is already revoked.', 'NOT_FOUND')
    return this.database.stepReviewedExtension.findUniqueOrThrow({ where: { id_version: { id, version } } })
  }

  static artifactHash(value: {
    sourceHash: string
    compiledHash: string
    conformanceHash: string
    manifestJson: string
  }) {
    return `sha256:${createHash('sha256').update(canonicalStepDefinitionJson(value)).digest('hex')}`
  }
}
