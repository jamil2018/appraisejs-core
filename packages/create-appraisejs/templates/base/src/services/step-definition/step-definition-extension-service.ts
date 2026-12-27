import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import ts from 'typescript'
import { z } from 'zod'

import type { PrismaClient } from '@prisma/client'
import {
  canonicalStepDefinitionJson,
  stepDefinitionContentHash,
  stepDefinitionSchema,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import {
  generateStepDefinitionContract,
  generateStepDefinitionHandlerBoilerplate,
} from '../../../packages/cucumber-runtime/src/step-definitions/artifact-contract.ts'
import { ServiceError } from '@/services/shared/errors'
import { checkHandlerTypes } from './step-handler-compiler'

const MAX_SOURCE_BYTES = 65_536
const EXAMPLE_TIMEOUT_MS = 1_000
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
  handlerSource: z
    .string()
    .min(1)
    .refine(value => Buffer.byteLength(value) <= MAX_SOURCE_BYTES, 'Source is too large.'),
  examples: z.array(z.object({ name: z.string().min(1).max(200), inputs: z.record(z.string(), z.unknown()) })).max(20),
})

const runtimeCapabilityImports: Record<string, readonly string[]> = {
  browser: ['@playwright/test'],
  api: [],
  node: [],
  database: [],
}

export { generateStepDefinitionContract, generateStepDefinitionHandlerBoilerplate }

function inspectSource(source: string, runtime: string) {
  const sourceFile = ts.createSourceFile('handler.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const issues: string[] = []
  const allowedImports = new Set(['./contract.js', ...(runtimeCapabilityImports[runtime] ?? [])])
  const importIssue = (node: ts.Node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return null
    return allowedImports.has(node.moduleSpecifier.text)
      ? null
      : `Import "${node.moduleSpecifier.text}" is not allowed by the declared runtime.`
  }
  const globalIssue = (node: ts.Node) => {
    if (!ts.isIdentifier(node) || !forbiddenGlobals.has(node.text)) return null
    if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) return null
    return `Global "${node.text}" is not allowed.`
  }
  const inspectNode = (node: ts.Node) =>
    [
      importIssue(node),
      ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
        ? 'Dynamic imports are not allowed.'
        : null,
      ts.isMetaProperty(node) ? 'import.meta is not allowed.' : null,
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
    .map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n'))
  if (!diagnostics.length) diagnostics.push(...checkHandlerTypes(source, contract, runtime === 'browser'))
  return { compiledSource: diagnostics.length ? null : result.outputText, diagnostics }
}

function isUntouchedHandlerScaffold(source: string, definition: StepDefinition) {
  const normalize = (value: string) => value.replaceAll('\r\n', '\n').trim()
  return normalize(source) === normalize(generateStepDefinitionHandlerBoilerplate(definition))
}

function artifactManifest(definition: StepDefinition, sourceHash: string, contractHash: string) {
  if (definition.execution.kind !== 'reviewed-extension')
    throw new ServiceError('A reviewed-extension binding is required.', 'VALIDATION')
  return {
    schemaVersion: '1',
    extension: { id: definition.execution.extensionId, version: definition.execution.extensionVersion },
    exportName: definition.execution.exportName,
    runtime: definition.execution.runtime,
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
  if (type === 'json') return true
  if (type === 'number') return typeof value === 'number'
  if (type === 'boolean') return typeof value === 'boolean'
  return typeof value === 'string'
}

// Node 20 names the permission model flag --experimental-permission; Node 22.13+ names it --permission.
const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission')
  ? '--permission'
  : '--experimental-permission'
const MAX_EXAMPLE_OUTPUT_BYTES = 262_144

/** Trusted runner: reads one example from stdin, runs the handler, prints one JSON line. */
const exampleRunnerSource = `
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) raw += chunk
  const job = JSON.parse(raw)
  const write = value => process.stdout.write(JSON.stringify(value) + '\\n')
  try {
    const loaded = await import('data:text/javascript;base64,' + Buffer.from(job.source).toString('base64'))
    const handler = loaded.handler ?? loaded.default?.handler
    if (typeof handler !== 'function') throw new Error('Compiled artifact does not export handler.')
    const output = await handler(job.inputs, { runtime: job.runtime, signal: new AbortController().signal })
    write({ ok: true, output })
  } catch (error) {
    write({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
`

/**
 * Runs one behavioral example in a separate Node process that cannot read or write files, start processes or
 * workers, or compile code from strings (which blocks escapes such as constructor.constructor). It gets no
 * environment variables. The static check stays as defence in depth, not as the boundary.
 */
async function runExample(
  compiledSource: string,
  definition: StepDefinition,
  example: { name: string; inputs: Record<string, unknown> },
  signal?: AbortSignal,
) {
  return new Promise<{ name: string; passed: boolean; error?: string }>(resolve => {
    if (signal?.aborted) return resolve({ name: example.name, passed: false, error: 'Conformance was cancelled.' })
    const child = spawn(
      process.execPath,
      [permissionFlag, '--disallow-code-generation-from-strings', '--input-type=module', '--eval', exampleRunnerSource],
      { env: {} as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    )
    let settled = false
    let stdout = ''
    const finish = (result: { name: string; passed: boolean; error?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      child.kill('SIGKILL')
      resolve(result)
    }
    const onAbort = () => finish({ name: example.name, passed: false, error: 'Conformance was cancelled.' })
    const timer = setTimeout(
      () => finish({ name: example.name, passed: false, error: `Timed out after ${EXAMPLE_TIMEOUT_MS}ms.` }),
      EXAMPLE_TIMEOUT_MS,
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    child.once('error', error => finish({ name: example.name, passed: false, error: error.message }))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > MAX_EXAMPLE_OUTPUT_BYTES)
        return finish({ name: example.name, passed: false, error: 'Example output is too large.' })
      const line = stdout.indexOf('\n')
      if (line < 0) return
      let result: { ok: boolean; output?: unknown; error?: string }
      try {
        result = JSON.parse(stdout.slice(0, line))
      } catch {
        return finish({ name: example.name, passed: false, error: 'Example produced unreadable output.' })
      }
      if (!result.ok) return finish({ name: example.name, passed: false, error: result.error })
      const output = result.output as Record<string, unknown> | null
      const valid =
        Boolean(output) && definition.outputs.every(item => matchesOutputType(output?.[item.name], item.type))
      finish({ name: example.name, passed: valid, error: valid ? undefined : 'Output does not match the contract.' })
    })
    child.once('close', code =>
      finish({
        name: example.name,
        passed: false,
        error: `Example process exited (${code ?? 'signal'}) without a result.`,
      }),
    )
    child.stdin.on('error', () => undefined)
    child.stdin.end(
      JSON.stringify({
        source: compiledSource,
        inputs: example.inputs,
        runtime: definition.execution.kind === 'reviewed-extension' ? definition.execution.runtime : 'node',
      }),
    )
  })
}

type CompileResult = ReturnType<typeof compileSource>
type DraftExample = { name: string; inputs: Record<string, unknown> }
type ExampleResult = Awaited<ReturnType<typeof runExample>>

function conformanceEvidence(result: CompileResult, examples: DraftExample[], exampleResults: ExampleResult[]) {
  const hasExamples = examples.length > 0
  const examplesPassed = exampleResults.every(example => example.passed)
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
      },
    ],
  }
}

async function executeExamples(
  compiledSource: string | null,
  definition: StepDefinition,
  examples: DraftExample[],
  signal?: AbortSignal,
) {
  if (!compiledSource) return []
  return Promise.all(examples.map(example => runExample(compiledSource, definition, example, signal)))
}

const clearReview = {
  validationReportJson: null,
  reviewedDraftHash: null,
  reviewedBy: null,
  reviewedAt: null,
  reviewReceiptJson: null,
  reviewReceiptHash: null,
}
function coordinatorScope(targetProjectId?: string) {
  return targetProjectId ? { targetProjectId, reviewedAt: null } : {}
}
function staleArtifact() {
  return new ServiceError(
    'The saved Step Definition changed during verification. Reopen it before continuing.',
    'CONFLICT',
    409,
  )
}

export class StepDefinitionExtensionService {
  constructor(
    private readonly database: PrismaClient,
    private readonly stagingRoot = path.join(process.cwd(), '.appraise', 'step-definitions', 'drafts'),
  ) {}

  async saveDraftArtifact(draftId: string, expectedRevision: number, value: unknown, coordinatorTarget?: string) {
    const input = stepDefinitionArtifactInputSchema.parse(value)
    const draft = await this.database.stepDefinitionDraft.findUnique({ where: { id: draftId } })
    if (!draft) throw new ServiceError(`Step Definition draft ${draftId} was not found.`, 'NOT_FOUND')
    if (draft.revision !== expectedRevision)
      throw new ServiceError(`Step Definition draft ${draftId} revision is stale.`, 'CONFLICT')
    const definition = stepDefinitionSchema.parse(JSON.parse(draft.draftJson))
    const contractSource = generateStepDefinitionContract(definition)
    const sourceHash = stepDefinitionContentHash(input.handlerSource)
    const manifest = artifactManifest(definition, sourceHash, stepDefinitionContentHash(contractSource))
    await stageArtifact(this.stagingRoot, draftId, {
      'definition.json': canonicalStepDefinitionJson(definition),
      'contract.ts': contractSource,
      'handler.ts': input.handlerSource,
      'examples.json': canonicalStepDefinitionJson(input.examples),
      'manifest.json': canonicalStepDefinitionJson(manifest),
    })
    return this.database.$transaction(async tx => {
      const current = await tx.stepDefinitionDraft.updateMany({
        where: { id: draftId, revision: expectedRevision, ...coordinatorScope(coordinatorTarget) },
        data: { ...clearReview, ...(coordinatorTarget ? { revision: { increment: 1 } } : {}) },
      })
      if (!current.count) throw staleArtifact()
      return tx.stepDefinitionDraftArtifact.upsert({
        where: { draftId },
        create: {
          draftId,
          contractSource,
          handlerSource: input.handlerSource,
          examplesJson: canonicalStepDefinitionJson(input.examples),
          manifestJson: canonicalStepDefinitionJson(manifest),
          sourceHash,
        },
        update: {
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
    })
  }

  async compileDraftArtifact(
    draftId: string,
    expectedRevision: number,
    signal?: AbortSignal,
    coordinatorTarget?: string,
  ) {
    const artifact = await this.database.stepDefinitionDraftArtifact.findUnique({
      where: { draftId },
      include: { draft: true },
    })
    if (!artifact) throw new ServiceError('Handler source has not been saved.', 'VALIDATION')
    if (artifact.draft.revision !== expectedRevision)
      throw new ServiceError(`Step Definition draft ${draftId} revision is stale.`, 'CONFLICT')
    const definition = stepDefinitionSchema.parse(JSON.parse(artifact.draft.draftJson))
    if (definition.execution.kind !== 'reviewed-extension')
      throw new ServiceError('A reviewed-extension binding is required.', 'VALIDATION')
    const result = isUntouchedHandlerScaffold(artifact.handlerSource, definition)
      ? {
          compiledSource: null,
          diagnostics: ['Replace the generated handler placeholder with an implementation before running conformance.'],
        }
      : compileSource(artifact.handlerSource, definition.execution.runtime, generateStepDefinitionContract(definition))
    const compiledHash = result.compiledSource ? stepDefinitionContentHash(result.compiledSource) : null
    const examples = JSON.parse(artifact.examplesJson) as DraftExample[]
    const exampleResults = await executeExamples(result.compiledSource, definition, examples, signal)
    if (result.compiledSource) await stageArtifact(this.stagingRoot, draftId, { 'handler.mjs': result.compiledSource })
    const conformance = conformanceEvidence(result, examples, exampleResults)
    const conformanceHash = stepDefinitionContentHash(conformance)
    const binding = compiledHash
      ? {
          ...definition,
          execution: { ...definition.execution, sourceHash: artifact.sourceHash, compiledHash },
        }
      : null
    const updated = await this.database.$transaction(async tx => {
      const current = await tx.stepDefinitionDraft.updateMany({
        where: {
          id: draftId,
          revision: expectedRevision,
          ...coordinatorScope(coordinatorTarget),
          artifact: {
            is: {
              sourceHash: artifact.sourceHash,
              examplesJson: artifact.examplesJson,
              manifestJson: artifact.manifestJson,
            },
          },
        },
        data: {
          ...clearReview,
          ...(binding
            ? {
                draftJson: canonicalStepDefinitionJson(binding),
                draftHash: stepDefinitionContentHash(binding),
                revision: { increment: 1 },
              }
            : {}),
        },
      })
      if (!current.count) throw staleArtifact()
      return tx.stepDefinitionDraftArtifact.update({
        where: { draftId },
        data: {
          compiledSource: result.compiledSource,
          compiledHash,
          diagnosticsJson: canonicalStepDefinitionJson(result.diagnostics),
          conformanceJson: canonicalStepDefinitionJson(conformance),
          conformanceHash,
          reviewedArtifactHash: null,
        },
      })
    })
    return { ...updated, revision: expectedRevision + (binding ? 1 : 0), diagnostics: result.diagnostics, conformance }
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
