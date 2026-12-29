import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { resolveMcpConfig } from '../mcp-config.mjs'

describe('MCP setup config', () => {
  it('shares endpoint and stdio registration details for a built local CLI', ({ onTestFinished }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'appraise-hub-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const cliPath = path.join(root, 'packages', 'appraisejs', 'dist', 'cli.js')
    mkdirSync(path.dirname(cliPath), { recursive: true })
    writeFileSync(cliPath, '')
    const config = resolveMcpConfig(root, {
      NODE_ENV: 'test',
      APPRAISE_MCP_HOST: '127.0.0.1',
      APPRAISE_MCP_PORT: '3999',
      APPRAISE_MCP_PATH: 'custom-mcp',
      APPRAISE_MCP_BASE_URL: 'http://127.0.0.1:3998',
    })

    expect(config.endpoint).toBe('http://127.0.0.1:3999/custom-mcp')
    expect(config.directStdioConfig).toEqual({
      command: process.execPath,
      args: [cliPath, 'mcp', '--cwd', root, '--base-url', 'http://127.0.0.1:3998'],
    })
    expect(config.codex).toEqual({
      inspectCommand: 'codex mcp get appraisejs',
      removeCommand: 'codex mcp remove appraisejs',
      addCommand: `codex mcp add appraisejs -- '${process.execPath}' '${cliPath}' 'mcp' '--cwd' '${root}' '--base-url' 'http://127.0.0.1:3998'`,
      verifyCommand: 'codex mcp get appraisejs',
    })
    expect(config).not.toHaveProperty('skillPath')
  })

  it('uses the PATH CLI and shell-quotes an unbuilt workspace path', () => {
    const config = resolveMcpConfig("/tmp/appraise'$workspace")

    expect(config.directStdioConfig!.command).toBe('appraisejs')
    expect(config.directStdioConfig!.args[0]).toBe('mcp')
    expect(config.codex!.addCommand).toContain("'--cwd' '/tmp/appraise'\"'\"'$workspace'")
  })
})

it('never substitutes a PATH CLI for a generated project', ({ onTestFinished }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'generated app '))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const cli = path.join(root, 'node_modules', 'appraisejs')
  const entry = path.join(cli, 'dist', 'cli.js')
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.1' }))
  expect(resolveMcpConfig(root).directStdioConfig).toBeNull()
  mkdirSync(path.dirname(entry), { recursive: true })
  writeFileSync(entry, '')
  for (const version of ['0.4.0', '2.0.1']) {
    writeFileSync(path.join(cli, 'package.json'), JSON.stringify({ name: 'appraisejs', version }))
    const config = resolveMcpConfig(root)
    if (version === '0.4.0') expect(config.stdioPrerequisite).toContain('appraisejs@2.0.1')
    else expect(config.directStdioConfig?.args[0]).toBe(entry)
  }
})
