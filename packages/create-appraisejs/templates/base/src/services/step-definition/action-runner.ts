import { spawn } from 'node:child_process'
import { SourceMap, createRequire } from 'node:module'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import ts from 'typescript'

import { actionCallError, type ActionPageBridge, type ActionPageCall } from './action-page-bridge'

// Node 20 names the permission model flag --experimental-permission; Node 22.13+ names it --permission.
const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission')
  ? '--permission'
  : '--experimental-permission'
const MAX_OUTPUT_CHARACTERS = 262_144
const MAX_PAGE_CALLS = 5_000
const TEST_MODULE = '@playwright/test'

export type ActionRunResult = {
  ok: boolean
  output?: unknown
  error?: string
  /** The line of the action's own source that failed, when it is known. */
  line?: number
  /** What the action wrote with console.log. */
  logs: string[]
}
type RunnerMessage =
  | { type: 'ready' }
  | { type: 'log'; text: string }
  | { type: 'done'; ok: boolean; output?: unknown; error?: string; stack?: string }
  | ({ type: 'call' } & ActionPageCall)

const dataModule = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const expectModule = dataModule("export const expect = globalThis[Symbol.for('appraise.action.expect')]")

/** The runner's own expect stands in for Playwright's, so a check on a locator reaches the page the app holds. */
function runnableModule(compiledSource: string) {
  const file = ts.createSourceFile('handler.mjs', compiledSource, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS)
  const specifier = file.statements
    .filter(ts.isImportDeclaration)
    .map(statement => statement.moduleSpecifier)
    .filter(ts.isStringLiteral)
    .find(literal => literal.text === TEST_MODULE)
  if (!specifier) return { module: dataModule(compiledSource), usesExpect: false }
  const source = `${compiledSource.slice(0, specifier.getStart(file))}'${expectModule}'${compiledSource.slice(specifier.end)}`
  return { module: dataModule(source), usesExpect: true }
}

/** Finds the first stack entry inside the action, then maps the compiled line back to the line the person wrote. */
function sourceLine(stack: string | undefined, module: string, handlerSource: string) {
  const start = stack?.indexOf(`${module}:`) ?? -1
  if (start < 0) return undefined
  const position = /^(\d+):(\d+)/.exec(stack!.slice(start + module.length + 1))
  if (!position) return undefined
  const { sourceMapText } = ts.transpileModule(handlerSource, {
    fileName: 'handler.ts',
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, sourceMap: true },
  })
  if (!sourceMapText) return undefined
  const entry = new SourceMap(JSON.parse(sourceMapText)).findEntry(Number(position[1]) - 1, Number(position[2]) - 1)
  return 'originalLine' in entry ? entry.originalLine + 1 : undefined
}

/**
 * Runs one example in a separate Node process that cannot write files, start processes or workers, or compile code
 * from strings (which blocks escapes such as constructor.constructor). It gets no environment variables and may read
 * only the runner and, when the action uses expect, the installed packages. The static check stays as defence in
 * depth, not as the boundary. A page, when there is one, stays in this process behind ActionPageBridge.
 */
export async function runActionExample(input: {
  compiledSource: string
  handlerSource: string
  runtime: string
  inputs: Record<string, unknown>
  timeoutMs: number
  signal?: AbortSignal
  page?: {
    open: (notify: (message: Record<string, unknown>) => void) => ActionPageBridge
    url: string
    baseUrl: string
    selectors: Record<string, string>
  }
}): Promise<ActionRunResult> {
  const logs: string[] = []
  if (input.signal?.aborted) return { ok: false, error: 'The check was cancelled.', logs }
  const { module, usesExpect } = runnableModule(input.compiledSource)
  const root = process.cwd()
  const runner = path.join(root, 'scripts', 'action-runner.mjs')
  const testModule = usesExpect ? createRequire(path.join(root, 'package.json')).resolve(TEST_MODULE) : undefined
  const readable = [runner, ...(testModule ? [path.join(root, 'node_modules', path.sep)] : [])]
  return new Promise(resolve => {
    const child = spawn(
      process.execPath,
      [
        permissionFlag,
        ...readable.map(entry => `--allow-fs-read=${entry}`),
        '--disallow-code-generation-from-strings',
        runner,
      ],
      {
        env: {} as NodeJS.ProcessEnv,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
      },
    )
    let settled = false
    let calls = 0
    const finish = (result: Omit<ActionRunResult, 'logs'>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', onAbort)
      child.kill('SIGKILL')
      resolve({ ...result, logs })
    }
    const onAbort = () => finish({ ok: false, error: 'The check was cancelled.' })
    const timer = setTimeout(
      () =>
        finish({ ok: false, error: `Stopped after ${input.timeoutMs / 1_000} s, because the action didn’t finish.` }),
      input.timeoutMs,
    )
    input.signal?.addEventListener('abort', onAbort, { once: true })
    const send = (message: Record<string, unknown>) => {
      if (!settled && child.connected) child.send(message, () => undefined)
    }
    const bridge = input.page?.open(send)
    const answer = async (call: ActionPageCall) => {
      try {
        if (!bridge) throw new Error('This action doesn’t run in the browser, so it has no page.')
        send({ type: 'result', id: call.id, ok: true, ...(await bridge.run(call)) })
      } catch (error) {
        send({ type: 'result', id: call.id, ok: false, error: actionCallError(error) })
      }
    }
    const onDone = (message: Extract<RunnerMessage, { type: 'done' }>) => {
      if (!message.ok)
        return finish({
          ok: false,
          error: stripVTControlCharacters(String(message.error ?? '')).slice(0, 4_000) || 'The action failed.',
          line: sourceLine(message.stack, module, input.handlerSource),
        })
      if ((JSON.stringify(message.output) ?? '').length > MAX_OUTPUT_CHARACTERS)
        return finish({ ok: false, error: 'The action returned too much data.' })
      finish({ ok: true, output: message.output })
    }
    child.on('message', (message: RunnerMessage) => {
      if (settled) return
      if (message.type === 'done') return onDone(message)
      if (message.type === 'log') {
        if (logs.length < 200) logs.push(String(message.text).slice(0, 1_000))
        return
      }
      if (message.type === 'call') {
        if (++calls > MAX_PAGE_CALLS)
          return finish({ ok: false, error: `Stopped after ${MAX_PAGE_CALLS} calls to the page.` })
        void answer(message)
        return
      }
      const { page } = input
      send({
        type: 'start',
        module,
        testModule,
        inputs: input.inputs,
        runtime: input.runtime,
        ...(page && bridge
          ? { page: { root: bridge.firstRoot, url: page.url, baseUrl: page.baseUrl, selectors: page.selectors } }
          : {}),
      })
    })
    child.once('error', error => finish({ ok: false, error: error.message }))
    child.once('close', code =>
      finish({ ok: false, error: `The action stopped (${code ?? 'signal'}) without a result.` }),
    )
  })
}
