import assert from 'node:assert/strict'
import { execFileSync, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { PrismaClient } from '@prisma/client'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ensureLocalProjectIdentity } from '../../packages/appraisejs/dist/project-identity.js'
import { external, factory } from './workers.mjs'
import { recovery } from './recovery.mjs'
import { managed, independent } from './shop.mjs'

const selection = process.argv[2] ?? 'all'
const batches = { external, managed, independent, factory, recovery }
assert(['all', ...Object.keys(batches)].includes(selection))
const root = resolve('.appraisejs')
mkdirSync(root, { recursive: true })
const dir = mkdtempSync(join(root, 'qa-lab-'))
const runtime = join(dir, 'runtime')
mkdirSync(runtime)
const database = join(runtime, 'journeys.db')
const env = {
  PATH: process.env.PATH,
  HOME: runtime,
  CODEX_HOME: join(runtime, 'codex'),
  NEXT_TELEMETRY_DISABLED: '1',
  PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache/ms-playwright'),
  DATABASE_URL: 'file:' + database,
  APPRAISE_E2E_CHAT_JOURNEY_DB: database,
}
const evidence = join(dir, 'evidence.jsonl')
console.log(evidence)
let batch = 'setup'
let step = 'startup'
const calls = {}
function record(check, facts = {}) {
  appendFileSync(evidence, JSON.stringify({ batch, check, ...facts }) + '\n')
  console.log(batch, check)
}

async function port() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const value = socket.address().port
  await new Promise(resolve => socket.close(resolve))
  return value
}

let stop = false
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stop = true
    process.exitCode = 1
    record('interrupted', { signal, step })
  })

const cleanup = []
function supervise(child) {
  cleanup.push(async () => {
    if (child.exitCode !== null || child.signalCode) return
    const done = once(child, 'exit')
    child.kill('SIGTERM')
    await done
  })
  return child
}

async function listening(url) {
  try {
    const reply = await fetch(url, { signal: AbortSignal.timeout(120000) })
    await reply.body?.cancel()
    return reply.ok
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw error
    return false
  }
}

async function ready(child, url) {
  for (let i = 0; i < 240; i++) {
    assert(child.exitCode === null && !child.signalCode, 'Fixture stopped during setup')
    if (await listening(url)) return
    await delay(250)
  }
  throw Error('App startup timed out')
}

async function connect(kind, transport) {
  const client = new Client({ name: 'qa-lab-' + kind, version: '1' })
  cleanup.push(() => client.close())
  await client.connect(transport)
  const observedTools = (await client.listTools()).tools.map(t => t.name)
  const observedResources = (await client.listResources()).resources.map(r => r.uri)
  const { capabilities, canonicalProjectPath } = JSON.parse(
    (await client.readResource({ uri: 'appraise://project' })).contents[0].text,
  )
  async function call(name, args) {
    step = kind + ' ' + name
    assert(observedTools.includes(name), step)
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
    if (result.isError) throw Error(step + ' failed')
    const key = batch + '/' + kind
    calls[key] ??= {}
    calls[key][name] = (calls[key][name] ?? 0) + 1
    return JSON.parse(result.content[0].text)
  }
  async function check(expectedTargetWorkspacePath) {
    const d = await call('project_diagnostic', {
      observedTools,
      observedResources,
      expectedTargetWorkspacePath,
      observedMcpContractHash: capabilities.mcpContractHash,
      observedMcpSurfaceVersion: capabilities.mcpSurfaceVersion,
    })
    assert.equal(d.agentPreflight.status, 'ready', JSON.stringify(d.agentPreflight.layers))
    const scope = d.agentPreflight.layers.targetProjectBinding.matchedScope
    record('preflight', { kind, scope, contract: capabilities.mcpContractHash })
    return scope
  }
  return { check, call, canonicalProjectPath, contract: capabilities.mcpContractHash }
}

async function setup() {
  record('start', {
    selection,
    head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    node: process.version,
    startedAt: new Date().toISOString(),
    controlledProvider: true,
  })
  const appPort = await port()
  const url = 'http://127.0.0.1:' + appPort
  const server = supervise(
    fork('e2e/helpers/start-chat-journey-server.mjs', [String(appPort), '--controlled-design'], { env, execArgv: [] }),
  )
  const [{ app }] = await Promise.race([
    once(server, 'message'),
    once(server, 'exit').then(() => {
      throw Error('Fixture startup failed')
    }),
  ])
  cleanup.unshift(async () => assert(!existsSync(app), 'Disposable app still present'))
  await ready(server, url)
  const cli = resolve('packages/appraisejs/dist/cli.js')
  const args = ['--cwd', app, '--base-url', url, '--coordinator-id', 'fixture-lab']
  const stdio = await connect(
    'stdio',
    new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', ...args], env }),
  )
  assert.equal(stdio.canonicalProjectPath, app)
  await stdio.check()
  const httpPort = await port()
  const child = supervise(
    spawn(process.execPath, [cli, 'mcp-http', ...args, '--port', String(httpPort)], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    }),
  )
  const httpUrl = 'http://127.0.0.1:' + httpPort + '/mcp'
  const logs = createInterface({ input: child.stderr, signal: AbortSignal.timeout(30000) })
  let started = false
  try {
    const listening = 'AppraiseJS MCP HTTP server listening at ' + httpUrl
    for await (const line of logs) {
      if (line === listening) {
        started = true
        break
      }
    }
    assert(started, 'MCP HTTP failed to start')
  } finally {
    logs.close()
    child.stderr.resume()
  }
  const { identity } = await ensureLocalProjectIdentity(app)
  const http = await connect(
    'http',
    new StreamableHTTPClientTransport(new URL(httpUrl), {
      requestInit: { headers: { Authorization: 'Bearer ' + identity.token } },
    }),
  )
  assert.equal(http.canonicalProjectPath, app)
  assert.equal(http.contract, stdio.contract)
  async function register(name) {
    const path = join(runtime, name)
    mkdirSync(path)
    const { targetProject } = await stdio.call('project_add', {
      path,
      initializeGit: true,
      displayName: 'QA Pen Shop ' + name,
    })
    assert.equal(await stdio.check(path), 'target')
    assert.equal(await http.check(path), 'target')
    const target = targetProject.id
    assert((await http.call('project_list', {})).targetProjects.some(p => p.id === target && p.canonicalPath === path))
    record('registered', { target })
    return target
  }
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL })
  cleanup.push(() => db.$disconnect())
  const read = async (name, args) => {
    const first = await stdio.call(name, args)
    const second = await http.call(name, args)
    assert.deepEqual(first, second, name + ' read disagreed across transports')
    return first
  }
  return {
    url,
    db,
    register,
    stdio: stdio.call,
    http: http.call,
    read,
    record,
    mark: label => {
      step = label
    },
  }
}

try {
  const fixture = await setup()
  for (const [key, run] of Object.entries(batches)) {
    if (stop) break
    if (selection !== 'all' && selection !== key) continue
    batch = key
    step = 'starting'
    try {
      const target = await fixture.register(key)
      await run({ ...fixture, target })
      record('pass')
    } catch (error) {
      record('fail', { step })
      console.error(step, error.stack)
      process.exitCode = 1
    }
  }
} catch (error) {
  record('fail', { step })
  console.error(step, error.stack)
  process.exitCode = 1
} finally {
  batch = 'teardown'
  record('MCP responses', { calls })
  for (const close of cleanup.reverse())
    await close().catch(error => {
      record('fail', { step: 'close fixture' })
      console.error(error.message)
      process.exitCode = 1
    })
  rmSync(runtime, { recursive: true, force: true, maxRetries: 3 })
  record('runtime removed', {
    removed: !existsSync(runtime),
    endedAt: new Date().toISOString(),
    success: !process.exitCode,
  })
}
