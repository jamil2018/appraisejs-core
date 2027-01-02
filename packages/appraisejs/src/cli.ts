#!/usr/bin/env node
import { createRequire } from 'node:module'

import path from 'path'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { Command } from 'commander'
import { expectedAgentCapabilities } from './agent-setup-capabilities.js'
import {
  CoordinatorRequestError,
  coordinatorRequestError,
  createCoordinatorClient,
  createLocalCoordinatorFailure,
} from './coordinator-client.js'
import { diagnoseProject, formatMcpBootstrapError } from './diagnostics.js'
import { assertLoopbackMcpHost, DEFAULT_HTTP_MCP_BODY_LIMIT_BYTES } from './mcp-http-security.js'
import { runAppraiseHttpMcp, runAppraiseMcp } from './mcp.js'
import { callLocalMcpTool, parseMcpToolArguments, unwrapMcpToolResult } from './mcp-call.js'
import {
  disconnectLocalProjectIdentity,
  ensureLocalProjectIdentity,
  reconnectLocalProjectIdentity,
} from './project-identity.js'
import { runTestRunDiagnose } from './test-run-diagnose-cli.js'
import {
  appraisePluginMarketplaceRoot,
  inspectCodexCompatibility,
  installAppraisePlugin,
  uninstallAppraisePlugin,
} from './codex-compatibility.js'

const program = new Command()
const staleAgentCapabilityRecovery = [
  'Restart or reconnect the MCP/agent client.',
  'Restart the Appraise MCP sidecar.',
  'Rerun npm run setup:mcp and npm run setup:agent, then call project_diagnostic.',
]
const toolsNotVisibleRecovery = [
  'Register the Streamable HTTP endpoint or the stdio command with the agent client.',
  'Restart or reconnect the client after changing MCP registration.',
  'Run appraisejs agent setup --json and inspect httpMcpEndpoint, stdioFallback, and expectedCapabilities.',
  'Verify HTTP endpoint reachability after reconnect.',
  'If native tools still are not visible, stop and ask the user to reconnect or restart the client.',
]

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
program.name('appraisejs').version(version).description('AppraiseJS command line tools').showHelpAfterError()

program
  .command('launcher [action]')
  .description('Open this local app or manage its shortcut (open, install, remove, stop)')
  .option('--cwd <path>', 'Installed AppraiseJS directory', process.cwd())
  .action(async (action = 'open', options: { cwd: string }) => {
    const cwd = path.resolve(options.cwd)
    const script = path.join(cwd, 'scripts', 'launcher.mjs')
    const manifest = await readFile(path.join(cwd, 'package.json'), 'utf8').catch(() => null)
    if (!manifest || JSON.parse(manifest).scripts?.launcher !== 'node scripts/launcher.mjs' || !existsSync(script)) {
      throw new Error(
        'Check --cwd. This folder lacks launcher support. In an older AppraiseJS installation use npm run start or back up your data and upgrade the app.',
      )
    }
    const result = spawnSync(process.execPath, [script, action], { cwd, stdio: 'inherit' })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  })

type OnlineOptions = {
  cwd: string
  baseUrl: string
  coordinatorId: string
}

function resolveMcpEndpoint(options?: { host?: string; port?: string; path?: string }): string {
  const host = options?.host ?? process.env.APPRAISE_MCP_HOST ?? '127.0.0.1'
  assertLoopbackMcpHost(host)
  const port = options?.port ?? process.env.APPRAISE_MCP_PORT ?? '3010'
  const endpointPath = options?.path ?? process.env.APPRAISE_MCP_PATH ?? '/mcp'
  return `http://${host}:${port}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`
}

function addOnlineOptions(command: Command): Command {
  return command
    .option('--cwd <path>', 'Appraise project directory', process.cwd())
    .option('--base-url <url>', 'local AppraiseJS application URL', 'http://127.0.0.1:3000')
    .option(
      '--coordinator-id <id>',
      'stable coordinator identity',
      process.env.APPRAISE_COORDINATOR_ID ?? 'coordinator',
    )
}

async function onlineClient(options: OnlineOptions) {
  return createCoordinatorClient({ ...options, cwd: path.resolve(options.cwd) })
}

const locatorGraph = program.command('locator-graph').description('Query the read-only Appraise locator graph')
addOnlineOptions(
  locatorGraph
    .command('query')
    .requiredOption('--target <path-or-fingerprint>')
    .requiredOption('--journey-id <id>')
    .requiredOption('--from-id <id>')
    .option('--relation <relation>')
    .option('--to-type <type>')
    .option('--cursor <cursor>')
    .option('--limit <number>', 'bounded page size', '25')
    .option('--depth <number>', 'bounded traversal depth', '1')
    .option('--json'),
).action(async options =>
  runCommand(async () => {
    const client = await onlineClient(options)
    printJson(
      await client.queryLocatorGraph({
        target: options.target,
        journeyId: options.journeyId,
        fromId: options.fromId,
        relation: options.relation,
        toType: options.toType,
        cursor: options.cursor,
        limit: Number(options.limit),
        depth: Number(options.depth),
      }),
    )
  }, Boolean(options.json)),
)

const collaboration = program
  .command('collaboration')
  .description('Operate the project-bound repository collaboration control plane')

addOnlineOptions(
  collaboration
    .command('status')
    .requiredOption('--target <path-or-fingerprint>')
    .option('--json', 'print machine-readable JSON', false),
).action(async (options: OnlineOptions & { target: string; json: boolean }) => {
  await runCommand(
    async () => printJson(await (await onlineClient(options)).collaborationStatus(options.target)),
    options.json,
  )
})

function addCollaborationJsonCommand(
  name: string,
  description: string,
  call: (
    client: Awaited<ReturnType<typeof createCoordinatorClient>>,
    input: Record<string, unknown>,
    authorityReceipt?: string,
  ) => Promise<unknown>,
) {
  addOnlineOptions(
    collaboration
      .command(name)
      .description(description)
      .requiredOption('--input-json <json>', 'exact collaboration request object')
      .option('--json', 'print machine-readable JSON', false)
      .option('--authority-receipt-file <path>', 'file containing one local UI-issued authority receipt'),
  ).action(async (options: OnlineOptions & { inputJson: string; json: boolean; authorityReceiptFile?: string }) => {
    await runCommand(async () => {
      const authorityReceipt = options.authorityReceiptFile
        ? (await readFile(options.authorityReceiptFile, 'utf8')).trim()
        : undefined
      if (authorityReceipt && !/^[A-Za-z0-9_-]{43}$/.test(authorityReceipt))
        throw new Error('Authority receipt file must contain one 256-bit base64url token.')
      printJson(await call(await onlineClient(options), parseMcpToolArguments(options.inputJson), authorityReceipt))
    }, options.json)
  })
}

addCollaborationJsonCommand('connect', 'Connect a registered local target to its repository.', (client, input) =>
  client.collaborationConnect(input),
)
addCollaborationJsonCommand(
  'policy-update',
  'Update explicit collaboration permissions with a local UI-issued receipt.',
  (client, input, authorityReceipt) => client.collaborationPolicyUpdate(input, authorityReceipt),
)
addCollaborationJsonCommand(
  'prepare',
  'Prepare a durable receive or publish operation. Receives classify divergence internally.',
  (client, input) => client.collaborationPrepare(input),
)
addCollaborationJsonCommand('get', 'Read a target-scoped collaboration operation.', (client, input) =>
  client.collaborationGet(input),
)
addCollaborationJsonCommand(
  'decide',
  'Record reviewed collaboration resolutions with a local UI-issued receipt.',
  (client, input, authorityReceipt) => client.collaborationDecide(input, authorityReceipt),
)
addCollaborationJsonCommand(
  'execute',
  'Execute an exact prepared database operation or fixed Git step.',
  (client, input) => client.collaborationExecute(input),
)
addCollaborationJsonCommand('undo-prepare', 'Prepare a guarded inverse operation.', (client, input) =>
  client.collaborationUndoPrepare(input),
)
addCollaborationJsonCommand('worker-register', 'Register a collaboration worker session.', (client, input) =>
  client.collaborationWorkerRegister(input),
)
addCollaborationJsonCommand('work-claim', 'Claim collaboration work with a worker session.', (client, input) =>
  client.collaborationWorkClaim(input),
)
addCollaborationJsonCommand('work-heartbeat', 'Renew a collaboration work lease.', (client, input) =>
  client.collaborationWorkHeartbeat(input),
)
addCollaborationJsonCommand(
  'work-complete',
  'Submit exactly one complete record-only worker proposal.',
  (client, input) => client.collaborationWorkComplete(input),
)
addCollaborationJsonCommand(
  'handoff-redeem',
  'Redeem a ticket into one fenced short-lived proposal work session.',
  (client, input) => client.collaborationHandoffRedeem(input),
)

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2))
}

function printErrorJson(error: unknown): void {
  if (error instanceof CoordinatorRequestError) {
    printJson(coordinatorRequestError(error))
    return
  }
  printJson(
    createLocalCoordinatorFailure(
      'cli',
      'appraise_runtime_defect',
      error instanceof Error ? error.message : String(error),
    ),
  )
}

async function runCommand(action: () => Promise<void>, json: boolean): Promise<void> {
  try {
    await action()
  } catch (error) {
    if (!json) throw error
    printErrorJson(error)
    process.exitCode = 1
  }
}

function parsePort(value: string): number {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Expected --port to be an integer between 1 and 65535, received "${value}".`)
  }
  return port
}

const externalToolsHelp = 'also publish the tools that continue a legacy external Journey'

program
  .command('mcp')
  .description('Run the AppraiseJS MCP server over stdio')
  .option('--cwd <path>', 'Appraise project directory', process.cwd())
  .option('--base-url <url>', 'local AppraiseJS application URL', 'http://127.0.0.1:3000')
  .option('--coordinator-id <id>', 'stable coordinator identity', process.env.APPRAISE_COORDINATOR_ID ?? 'coordinator')
  .option('--external-tools', externalToolsHelp, process.env.APPRAISE_MCP_EXTERNAL_TOOLS === '1')
  .action(async (options: { cwd: string; baseUrl: string; coordinatorId: string; externalTools: boolean }) => {
    try {
      await runAppraiseMcp({
        cwd: path.resolve(options.cwd),
        baseUrl: options.baseUrl,
        coordinatorId: options.coordinatorId,
        externalTools: options.externalTools,
      })
    } catch (error) {
      console.error(formatMcpBootstrapError(error))
      process.exitCode = 1
    }
  })

program
  .command('mcp-http')
  .description('Run the AppraiseJS MCP server over Streamable HTTP')
  .option('--cwd <path>', 'Appraise project directory', process.cwd())
  .option('--base-url <url>', 'local AppraiseJS application URL', 'http://127.0.0.1:3000')
  .option('--coordinator-id <id>', 'stable coordinator identity', process.env.APPRAISE_COORDINATOR_ID ?? 'coordinator')
  .option('--host <host>', 'HTTP bind host', process.env.APPRAISE_MCP_HOST ?? '127.0.0.1')
  .option('--port <port>', 'HTTP bind port', process.env.APPRAISE_MCP_PORT ?? '3010')
  .option('--path <path>', 'HTTP MCP endpoint path', process.env.APPRAISE_MCP_PATH ?? '/mcp')
  .option('--body-limit-bytes <bytes>', 'maximum JSON request size', String(DEFAULT_HTTP_MCP_BODY_LIMIT_BYTES))
  .option('--max-concurrency <count>', 'maximum concurrent MCP requests', '16')
  .option('--external-tools', externalToolsHelp, process.env.APPRAISE_MCP_EXTERNAL_TOOLS === '1')
  .action(
    async (options: {
      cwd: string
      baseUrl: string
      coordinatorId: string
      host: string
      port: string
      path: string
      bodyLimitBytes: string
      maxConcurrency: string
      externalTools: boolean
    }) => {
      try {
        await runAppraiseHttpMcp({
          cwd: path.resolve(options.cwd),
          baseUrl: options.baseUrl,
          coordinatorId: options.coordinatorId,
          host: options.host,
          port: parsePort(options.port),
          path: options.path.startsWith('/') ? options.path : `/${options.path}`,
          bodyLimitBytes: parsePositiveInteger(options.bodyLimitBytes, '--body-limit-bytes'),
          maxConcurrency: parsePositiveInteger(options.maxConcurrency, '--max-concurrency'),
          externalTools: options.externalTools,
        })
      } catch (error) {
        console.error(formatMcpBootstrapError(error))
        process.exitCode = 1
      }
    },
  )

program
  .command('mcp-call')
  .description('Call one tool through the authenticated local HTTP MCP bridge')
  .argument('<tool>', 'MCP tool name')
  .option('--input-json <json>', 'tool arguments as a JSON object', '{}')
  .option('--cwd <path>', 'Appraise project directory', process.cwd())
  .option('--endpoint <url>', 'local AppraiseJS MCP endpoint')
  .action(async (tool: string, options: { inputJson: string; cwd: string; endpoint?: string }) =>
    runCommand(async () => {
      printJson(
        unwrapMcpToolResult(
          await callLocalMcpTool({
            cwd: path.resolve(options.cwd),
            endpoint: options.endpoint ?? resolveMcpEndpoint(),
            tool,
            arguments: parseMcpToolArguments(options.inputJson),
          }),
        ),
      )
    }, true),
  )

function parsePositiveInteger(value: string, option: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${option} must be a positive integer; received "${value}".`)
  }
  return parsed
}

program
  .command('doctor')
  .description('Diagnose local AppraiseJS CLI and MCP prerequisites')
  .option('--cwd <path>', 'Appraise project directory', process.cwd())
  .option('--base-url <url>', 'local AppraiseJS application URL', 'http://127.0.0.1:3000')
  .option('--json', 'print machine-readable JSON', false)
  .action(async (options: { cwd: string; baseUrl: string; json: boolean }) => {
    const result = await diagnoseProject({ cwd: options.cwd, baseUrl: options.baseUrl })
    console.log(
      options.json
        ? JSON.stringify(result, null, 2)
        : result.checks.map(check => `${check.status}: ${check.message}`).join('\n'),
    )
    if (!result.ok) process.exitCode = 1
  })

const agent = program.command('agent').description('Set up coding-agent access to AppraiseJS')

for (const [name, description, action] of [
  ['disconnect', 'Revoke local coordinator access for this project', disconnectLocalProjectIdentity],
  ['reconnect', 'Rotate the local credential and restore coordinator access', reconnectLocalProjectIdentity],
] as const) {
  agent
    .command(name)
    .description(description)
    .option('--cwd <path>', 'Appraise project directory', process.cwd())
    .option('--json', 'print machine-readable JSON', false)
    .action(async (options: { cwd: string; json: boolean }) => {
      await runCommand(async () => {
        const result = await action(path.resolve(options.cwd))
        const output = {
          action: name,
          projectFingerprint: result.details.projectFingerprint,
          localAccess: name === 'disconnect' ? 'disabled' : 'enabled',
          requiredClientAction:
            'Restart or reconnect the MCP/agent client. Reconcile any in-flight work in AppraiseJS before continuing.',
        }
        console.log(
          options.json
            ? JSON.stringify(output, null, 2)
            : `${name}: local coordinator access ${output.localAccess}. ${output.requiredClientAction}`,
        )
      }, options.json)
    })
}

const plugin = agent.command('plugin').description('Manage the package-shipped, skills-only Codex plugin')

plugin
  .command('path')
  .description('Print the package-shipped local Codex marketplace path')
  .option('--json', 'print machine-readable JSON', false)
  .action((options: { json: boolean }) => {
    const result = {
      marketplaceRoot: appraisePluginMarketplaceRoot(),
      lifecycleAuthority: false,
      mcpRegistrationChanged: false,
    }
    console.log(options.json ? JSON.stringify(result, null, 2) : result.marketplaceRoot)
  })

plugin
  .command('install')
  .description('Install or update the package-shipped skills-only Codex plugin')
  .option('--json', 'print machine-readable JSON', false)
  .action((options: { json: boolean }) => {
    const result = installAppraisePlugin()
    console.log(
      options.json
        ? JSON.stringify(result, null, 2)
        : result.checks.map(check => `${check.status}: ${check.message}`).join('\n'),
    )
    if (!result.successful) process.exitCode = 1
  })

plugin
  .command('uninstall')
  .description('Revoke local coordinator access, then remove the skills-only Codex plugin')
  .option('--cwd <path>', 'Appraise project directory', process.cwd())
  .option('--json', 'print machine-readable JSON', false)
  .action(async (options: { cwd: string; json: boolean }) => {
    await runCommand(async () => {
      const result = await uninstallAppraisePlugin(path.resolve(options.cwd))
      console.log(
        options.json
          ? JSON.stringify(result, null, 2)
          : result.checks.map(check => `${check.status}: ${check.message}`).join('\n'),
      )
      if (!result.successful) process.exitCode = 1
    }, options.json)
  })

agent
  .command('compatibility')
  .description('Inspect Codex plugin, marketplace, and MCP registration compatibility')
  .option('--json', 'print machine-readable JSON', false)
  .action((options: { json: boolean }) => {
    const result = inspectCodexCompatibility()
    console.log(
      options.json
        ? JSON.stringify(result, null, 2)
        : result.checks.map(check => `${check.status}: ${check.message}`).join('\n'),
    )
    if (!result.readyForFreshTask) process.exitCode = 1
  })

agent
  .command('setup')
  .description('Print MCP registration and restart guidance for coding agents')
  .option('--cwd <path>', 'Appraise project directory', process.cwd())
  .option('--base-url <url>', 'local AppraiseJS application URL', 'http://127.0.0.1:3000')
  .option('--host <host>', 'HTTP MCP bind host', process.env.APPRAISE_MCP_HOST ?? '127.0.0.1')
  .option('--port <port>', 'HTTP MCP port', process.env.APPRAISE_MCP_PORT ?? '3010')
  .option('--path <path>', 'HTTP MCP endpoint path', process.env.APPRAISE_MCP_PATH ?? '/mcp')
  .option('--json', 'print machine-readable JSON', false)
  .action(
    async (options: { cwd: string; baseUrl: string; host: string; port: string; path: string; json: boolean }) => {
      const cwd = path.resolve(options.cwd)
      const endpoint = resolveMcpEndpoint(options)
      const { identity } = await ensureLocalProjectIdentity(cwd)
      const stdio = { command: 'appraisejs', args: ['mcp', '--cwd', cwd, '--base-url', options.baseUrl] }
      const setup = {
        httpMcpEndpoint: endpoint,
        httpMcp: { url: endpoint, headers: { Authorization: `Bearer ${identity.token}` } },
        stdioFallback: stdio,
        currentBoundHubProject: cwd,
        requiredClientAction: 'Restart or reconnect the MCP/agent client after changing registration.',
        expectedCapabilities: expectedAgentCapabilities,
        staleCapabilityRecovery: staleAgentCapabilityRecovery,
        toolsNotVisibleRecovery,
        healthCheck: 'Run appraisejs doctor --json, then call MCP project_diagnostic after reconnecting.',
      }
      if (options.json) {
        printJson(setup)
        return
      }
      console.log('AppraiseJS agent setup')
      console.log(`\nHTTP MCP endpoint:\n${setup.httpMcpEndpoint}`)
      console.log('Authorization header: configured in `appraisejs agent setup --json` output (token hidden here).')
      console.log('\nStdio fallback command config:')
      console.log(JSON.stringify({ appraisejs: setup.stdioFallback }, null, 2))
      console.log(`\nCurrent bound hub project:\n${setup.currentBoundHubProject}`)
      console.log('\nExpected MCP capabilities after reconnect:')
      console.log(JSON.stringify(setup.expectedCapabilities, null, 2))
      console.log(`\n${setup.requiredClientAction}`)
      console.log(setup.healthCheck)
      console.log('\nIf expected capabilities are missing:')
      for (const step of setup.staleCapabilityRecovery) console.log(`- ${step}`)
      console.log('\nIf setup text is visible but native MCP tools are not:')
      for (const step of setup.toolsNotVisibleRecovery) console.log(`- ${step}`)
    },
  )

const project = program.command('project').description('Manage repos attached to the local AppraiseJS hub')

addOnlineOptions(
  project
    .command('add')
    .argument('<target>', 'target application workspace path or HTTP(S) URL')
    .option('--display-name <name>', 'display label for the target project')
    .option('--init-git', 'initialize a main-branch Git repository when the target workspace is empty', false)
    .option('--json', 'print machine-readable JSON', false),
).action(async (target: string, options: OnlineOptions & { displayName?: string; initGit: boolean; json: boolean }) => {
  const isRemoteTarget = /^https?:\/\//i.test(target)
  await runCommand(
    async () =>
      printJson(
        await (
          await onlineClient(options)
        ).addTargetProject(
          isRemoteTarget
            ? { url: target, ...(options.displayName ? { displayName: options.displayName } : {}) }
            : {
                path: target,
                ...(options.displayName ? { displayName: options.displayName } : {}),
                ...(options.initGit ? { initializeGit: true } : {}),
              },
        ),
      ),
    options.json,
  )
})

addOnlineOptions(project.command('list').option('--json', 'print machine-readable JSON', false)).action(
  async (options: OnlineOptions & { json: boolean }) => {
    await runCommand(async () => printJson(await (await onlineClient(options)).listTargetProjects()), options.json)
  },
)

const testRun = program.command('test-run').description('Inspect managed Appraise test runs')

addOnlineOptions(
  testRun
    .command('diagnose')
    .requiredOption('--run-id <id>', 'managed TestRun public run id')
    .requiredOption('--target <target>', 'registered target reference')
    .option('--json', 'print the exact machine-readable diagnostic DTO', false),
).action(async (options: OnlineOptions & { runId: string; target: string; json: boolean }) => {
  await runCommand(async () => {
    const client = await onlineClient(options)
    const outcome = await runTestRunDiagnose(options, {
      diagnose: runId => client.diagnoseTestRun(runId, options.target) as Promise<Record<string, unknown>>,
      write: value => console.log(value),
    })
    if (outcome.exitCode) process.exitCode = outcome.exitCode
  }, options.json)
})

program.parseAsync(process.argv).catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
