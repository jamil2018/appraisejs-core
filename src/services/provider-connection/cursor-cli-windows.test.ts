import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveCursorCli } from './cursor-cli'
import {
  openWindowsSignInPage,
  removePlaintextSignIn,
  runConfinedPowerShell,
  verifyWindowsEncryption,
  windowsCursorEnvironment,
  withWindowsCursorProfile,
} from './cursor-cli-windows'

const link = 'https://cursor.com/loginDeepControl?challenge=a-b_c&uuid=1-2&mode=login&redirectTarget=cli'

function signIn(open: (link: string) => Promise<void>) {
  const stdout = new PassThrough()
  const stop = vi.fn()
  const onOpen = vi.fn()
  openWindowsSignInPage({ child: { stdout } as unknown as ChildProcessWithoutNullStreams, stop }, onOpen, open)
  return { stdout, stop, onOpen }
}

it('opens the complete sign-in link once, even when it arrives in pieces', async () => {
  const open = vi.fn(async () => undefined)
  const { stdout, onOpen, stop } = signIn(open)
  stdout.write(`Open a browser and navigate to this link: ${link.slice(0, 60)}`)
  await new Promise(setImmediate)
  expect(open).not.toHaveBeenCalled()
  stdout.write(`${link.slice(60)}\n${link}\n`)
  await vi.waitFor(() => expect(onOpen).toHaveBeenCalledOnce())
  expect(open.mock.calls).toEqual([[link]])
  expect(stop).not.toHaveBeenCalled()
})

it('ends the sign-in when the browser cannot be opened', async () => {
  const { stdout, stop, onOpen } = signIn(() => Promise.reject(new Error('no browser')))
  stdout.write(`${link}\n`)
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
  expect(onOpen).not.toHaveBeenCalled()
})

it('removes every readable copy of the sign-in and keeps the encrypted one', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'appraise-grok-plaintext-'))
  const store = path.join(profile, 'AppData', 'Cursor')
  const tokens = JSON.stringify({ accessToken: 'simulated', refreshToken: 'simulated' })
  try {
    await mkdir(store, { recursive: true })
    await writeFile(path.join(store, 'auth.dpapi'), '{"version":1,"dpapi":"AQ=="}')
    await writeFile(path.join(store, 'auth.json'), '{"storedIn":"os-secret-store"}')
    await writeFile(path.join(store, 'auth.json.123.tmp'), tokens)
    await removePlaintextSignIn(profile)
    expect((await readdir(store)).sort()).toEqual(['auth.dpapi', 'auth.json'])
    await writeFile(path.join(store, 'auth.json'), tokens)
    await removePlaintextSignIn(profile)
    expect(await readdir(store)).toEqual(['auth.dpapi'])
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})

// These run the published Grok Build CLI for Windows. The sign-in is made up, so no account is reachable with it.
const installed = process.env.APPRAISE_CURSOR_CLI_ARCHIVE

describe.skipIf(process.platform !== 'win32' || !installed)('Grok Build on Windows', { timeout: 180_000 }, () => {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const token = [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: 'auth0|user_simulated', exp: Math.floor(Date.now() / 1000) + 86_400, type: 'session' }),
    'c2ln',
  ].join('.')
  let home: string

  async function connectedCli() {
    const cli = await resolveCursorCli()
    if (!cli) throw new Error('Grok Build was not accepted.')
    return cli
  }
  const account = async () => JSON.parse((await (await connectedCli()).auth('status')).output)
  const store = () => path.join(home, '.appraise-cursor', 'profile', 'AppData', 'Cursor')

  // Encrypts under the same restrictions as Grok Build, in the format that it reads.
  async function saveSignIn() {
    await withWindowsCursorProfile(async profile => {
      const options = {
        cwd: profile,
        env: { NODE_ENV: 'test' as const, ...windowsCursorEnvironment(profile, profile) },
      }
      await verifyWindowsEncryption(options)
      const dpapi = await runConfinedPowerShell(
        "Add-Type -AssemblyName System.Security;$d=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd());[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($d,$null,'CurrentUser')))",
        options,
        undefined,
        JSON.stringify({ accessToken: token, refreshToken: token }),
      )
      await writeFile(path.join(store(), 'auth.dpapi'), JSON.stringify({ version: 1, dpapi }))
      await writeFile(path.join(store(), 'auth.json'), '{"storedIn":"os-secret-store"}')
    })
  }

  beforeEach(async () => {
    home = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-grok-windows-test-'))
    vi.stubEnv('USERPROFILE', home)
    expect(homedir()).toBe(home)
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })

  it('reads the encrypted sign-in, never leaves a readable one and signs out', async () => {
    expect(await account()).toMatchObject({ status: 'unauthenticated' })
    await saveSignIn()
    expect(await account()).toMatchObject({ hasAccessToken: true, hasRefreshToken: true })
    for (const name of await readdir(store()))
      expect(await readFile(path.join(store(), name), 'utf8')).not.toContain(token)
    await (await connectedCli()).auth('logout')
    expect(await account()).toMatchObject({ status: 'unauthenticated', hasAccessToken: false })
    expect(await readdir(store())).not.toContain('auth.dpapi')
  })

  it('does not use a sign-in that was saved without encryption', async () => {
    await account()
    await writeFile(path.join(store(), 'auth.json'), JSON.stringify({ accessToken: token, refreshToken: token }))
    expect(await account()).toMatchObject({ hasAccessToken: false })
    expect(await readdir(store())).not.toContain('auth.json')
  })

  it('answers a lookup through the agent protocol and stops it afterwards', async () => {
    const reply = await (
      await connectedCli()
    ).lookup(async child => {
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } })}\n`,
      )
      return new Promise<string>(resolve => child.stdout.once('data', chunk => resolve(String(chunk))))
    }, AbortSignal.timeout(60_000))
    expect(JSON.parse(reply)).toMatchObject({ id: 1, result: { protocolVersion: 1 } })
  })
})
