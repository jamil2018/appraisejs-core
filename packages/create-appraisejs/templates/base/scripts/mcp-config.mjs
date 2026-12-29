import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

function envValue(env, key, fallback) {
  return env[key] ?? fallback
}

function normalizeEndpointPath(endpointPath) {
  return endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'"'"'`)}'`
}

export function projectCli(root) {
  const manifest = path.join(root, 'package.json')
  const source = path.join(root, 'packages', 'appraisejs')
  if (existsSync(source) || !existsSync(manifest)) return null
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'))
  const directory = path.join(root, 'node_modules', 'appraisejs')
  const file = path.join(directory, 'package.json')
  const entry = path.join(directory, 'dist', 'cli.js')
  const installed = existsSync(file) && JSON.parse(readFileSync(file, 'utf8'))
  const ready = installed?.name === 'appraisejs' && installed.version === version && existsSync(entry)
  return {
    entry,
    version,
    ready,
    guidance: `Install appraisejs@${version} locally with npm run setup:agent -- --install`,
  }
}

export function resolveMcpConfig(cwd = process.cwd(), env = process.env) {
  const endpointPath = normalizeEndpointPath(envValue(env, 'APPRAISE_MCP_PATH', '/mcp'))
  const host = envValue(env, 'APPRAISE_MCP_HOST', '127.0.0.1')
  const port = envValue(env, 'APPRAISE_MCP_PORT', '3010')
  const baseUrl = envValue(env, 'APPRAISE_MCP_BASE_URL', 'http://127.0.0.1:3000')
  const resolvedProjectPath = path.resolve(cwd)
  const project = projectCli(resolvedProjectPath)
  const cliPath = project?.entry ?? path.join(resolvedProjectPath, 'packages', 'appraisejs', 'dist', 'cli.js')
  const stdioArgs = ['mcp', '--cwd', resolvedProjectPath, '--base-url', baseUrl]
  const localCli = project ? project.ready : existsSync(cliPath)
  if (project && !localCli) {
    return {
      endpoint: `http://${host}:${port}${endpointPath}`,
      baseUrl,
      resolvedProjectPath,
      directStdioConfig: null,
      stdioPrerequisite: project.guidance,
      codex: null,
    }
  }
  const command = localCli ? process.execPath : 'appraisejs'
  const args = localCli ? [cliPath, ...stdioArgs] : stdioArgs
  const codexStdioCommand = [command, ...args].map(shellQuote).join(' ')

  return {
    endpoint: `http://${host}:${port}${endpointPath}`,
    baseUrl,
    resolvedProjectPath,
    directStdioConfig: { command, args },
    stdioPrerequisite: localCli ? null : 'Stdio requires the separate appraisejs CLI on the client PATH.',
    codex: {
      inspectCommand: 'codex mcp get appraisejs',
      removeCommand: 'codex mcp remove appraisejs',
      addCommand: `codex mcp add appraisejs -- ${codexStdioCommand}`,
      verifyCommand: 'codex mcp get appraisejs',
    },
  }
}
