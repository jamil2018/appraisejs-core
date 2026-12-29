#!/usr/bin/env node

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { projectCli, resolveMcpConfig } from './mcp-config.mjs'

const inventory = process.argv.includes('--scaffold')
  ? '../config/agent-setup-capabilities.json'
  : '../packages/appraisejs/src/agent-setup-capabilities.json'
const expectedCapabilities = JSON.parse(readFileSync(new URL(inventory, import.meta.url), 'utf8'))

function verifiedArchive(path, project) {
  const file = resolve(path)
  const pkg = JSON.parse(execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' }))
  if (pkg.name !== 'appraisejs' || pkg.version !== project.version) throw new Error(project.guidance)
  return file
}

function installExact(spec) {
  const args = ['install', '--save-exact', '--legacy-peer-deps', spec]
  const npm = process.env.npm_execpath
  if (npm?.endsWith('npm-cli.js')) execFileSync(process.execPath, [npm, ...args], { stdio: 'inherit' })
  else execFileSync('npm', args, { stdio: 'inherit' })
}

function installCli() {
  const project = projectCli(process.cwd())
  assert(project, 'Install only in a generated project.')
  const archive = process.argv[process.argv.indexOf('--install') + 1]
  if (archive) installExact(verifiedArchive(archive, project))
  else if (!project.ready) installExact(`appraisejs@${project.version}`)
  const installed = projectCli(process.cwd())
  assert(installed.ready, project.guidance)
}
if (process.argv.includes('--scaffold') && process.argv.includes('--install')) installCli()
const config = resolveMcpConfig()
const staleCapabilityRecovery = [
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

console.log(`AppraiseJS agent setup\n`)
console.log('Codex plugin: run `appraisejs agent plugin install --json`, then start a fresh task.')
console.log('Host compatibility: run `appraisejs agent compatibility --json`.\n')
console.log(`HTTP MCP endpoint:\n${config.endpoint}\n`)
if (config.stdioPrerequisite) console.log(config.stdioPrerequisite)
if (config.directStdioConfig) console.log('Stdio fallback command config:')
if (config.directStdioConfig) console.log(JSON.stringify({ appraisejs: config.directStdioConfig }, null, 2))
console.log(`\nCurrent bound hub project:\n${config.resolvedProjectPath}`)
console.log('\nExpected MCP capabilities after reconnect:')
console.log(JSON.stringify(expectedCapabilities, null, 2))
console.log('\nAfter changing MCP or skill registration, restart or reconnect the agent client.')
console.log(
  'Health check: run npm run setup:mcp for transport details, then call project_diagnostic after reconnecting.',
)
console.log('\nIf expected capabilities are missing:')
for (const step of staleCapabilityRecovery) console.log(`- ${step}`)
console.log('\nIf setup text is visible but native MCP tools are not:')
for (const step of toolsNotVisibleRecovery) console.log(`- ${step}`)
