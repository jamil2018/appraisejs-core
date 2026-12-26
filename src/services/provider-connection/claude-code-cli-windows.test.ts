import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { Entry } from '@napi-rs/keyring'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { spawnConfinedWindowsProcess } from '@/lib/windows/process-job'

import { assertClaudeCodeJourneyRequest, journeyArguments, profileDirectory } from './claude-code-cli'
import { resolveWindowsClaudeCodeCli } from './claude-code-cli-windows'

// These run the published Claude Code for Windows. The sign-in is made up and never leaves the machine.
const installed = process.env.APPRAISE_CLAUDE_CODE_EXECUTABLE
const signIn = JSON.stringify({
  claudeAiOauth: {
    accessToken: 'simulated-access',
    refreshToken: 'simulated-refresh',
    expiresAt: Date.now() + 60 * 60_000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: 'max',
  },
})

describe.skipIf(process.platform !== 'win32' || !installed)('Claude Code on Windows', { timeout: 60_000 }, () => {
  let home: string
  let profile: string

  function vaultEntry() {
    const service = `Claude Code-credentials-${createHash('sha256').update(profile).digest('hex').slice(0, 8)}`
    return Entry.withTarget(`${service}/claude-code-user`, service, 'claude-code-user')
  }
  async function connectedCli() {
    const cli = await resolveWindowsClaudeCodeCli()
    if (!cli) throw new Error('Claude Code was not accepted.')
    return cli
  }
  const loggedIn = async () => JSON.parse((await (await connectedCli()).run('status')).output).loggedIn

  beforeEach(async () => {
    home = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-claude-windows-test-'))
    vi.stubEnv('USERPROFILE', home)
    expect(homedir()).toBe(home)
    profile = await profileDirectory()
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })

  it('reads and clears the sign-in in Credential Manager and keeps the plaintext file blocked', async () => {
    expect(await loggedIn()).toBe(false)
    const entry = vaultEntry()
    entry.setSecret(Buffer.from(signIn))
    try {
      expect(await loggedIn()).toBe(true)
      await (await connectedCli()).run('logout')
      expect(await loggedIn()).toBe(false)
      expect(entry.getSecret()).toBeNull()
    } finally {
      entry.deletePassword()
    }
    expect((await stat(path.join(profile, '.credentials.json'))).isDirectory()).toBe(true)
  })

  it('refuses a plaintext sign-in and removes what a blocked save leaves behind', async () => {
    const cli = await connectedCli()
    const plaintext = path.join(profile, '.credentials.json')
    await writeFile(plaintext, signIn)
    await expect(cli.run('status')).rejects.toThrow('plaintext credential')
    await rm(plaintext)
    await writeFile(`${plaintext}.tmp.1`, signIn)
    await cli.run('status')
    expect((await readdir(profile)).filter(name => name.includes('.credentials.json'))).toEqual(['.credentials.json'])
  })

  it('refuses an executable that Anthropic did not sign', async () => {
    const other = path.join(home, 'claude.exe')
    await copyFile(process.execPath, other)
    vi.stubEnv('APPRAISE_CLAUDE_CODE_EXECUTABLE', other)
    expect(await resolveWindowsClaudeCodeCli()).toBeUndefined()
  })

  it.each([
    ['LOCALAPPDATA', path.join('Microsoft', 'WinGet')],
    ['ProgramFiles', 'WinGet'],
  ])('finds the copy that WinGet keeps under %s', async (variable, winget) => {
    vi.stubEnv('APPRAISE_CLAUDE_CODE_EXECUTABLE', undefined)
    vi.stubEnv('LOCALAPPDATA', path.join(home, 'local'))
    vi.stubEnv('ProgramFiles', path.join(home, 'programs'))
    expect(await resolveWindowsClaudeCodeCli()).toBeUndefined()
    const image = path.join('Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe', 'claude.exe')
    const destination = path.join(process.env[variable]!, winget, image)
    await mkdir(path.dirname(destination), { recursive: true })
    await copyFile(installed!, destination)
    expect(await loggedIn()).toBe(false)
  })

  it('delivers the largest accepted schema and refuses a larger one before starting', async () => {
    const quotes = (count: number) => ({ description: '"'.repeat(count) })
    expect(() => assertClaudeCodeJourneyRequest('prompt', quotes(7_600))).toThrow('schema is too large')
    const schema = quotes(7_400)
    expect(() => assertClaudeCodeJourneyRequest('prompt', schema)).not.toThrow()
    const args = journeyArguments(schema, { journeyModel: 'sonnet', journeyEffort: 'low' })
    const echo = ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args]
    const { child } = spawnConfinedWindowsProcess(process.execPath, echo, { cwd: home, env: process.env })
    child.stdin.end()
    expect(JSON.parse(await text(child.stdout))).toEqual(args)
  })
})
