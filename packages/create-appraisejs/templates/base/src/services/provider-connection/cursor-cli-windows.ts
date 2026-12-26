import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process'
import { lstat, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { promisify } from 'node:util'

import { spawnConfinedWindowsProcess, type WindowsJob } from '@/lib/windows/process-job'

import { cursorPrivateDirectory } from './cursor-profile'

const execute = promisify(execFile)
const signInLink = /https:\/\/cursor\.com\/loginDeepControl\?[\w.~%=&-]+(?=[^\w.~%=&-])/
const running = new Set<WindowsJob>()

const systemRoot = () => process.env.SystemRoot ?? 'C:\\Windows'
const systemTool = (name: string) => path.join(systemRoot(), 'System32', name)

export async function runWindowsTar(args: string[]) {
  const { stdout } = await execute(systemTool('tar.exe'), args, {
    maxBuffer: 1024 * 1024,
    timeout: 120_000,
    windowsHide: true,
    env: { NODE_ENV: 'production', SystemRoot: systemRoot() },
  })
  return stdout.replaceAll('\r\n', '\n')
}

/**
 * Grok Build cannot write outside its profile. It runs Windows PowerShell for each encryption and
 * decryption of the sign-in, so the job admits that and its console host, equally confined.
 * Reading other files and connecting without the relay are not blocked by Windows here.
 */
export function startWindowsCursorCommand(
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const { child, job } = spawnConfinedWindowsProcess(executable, args, { ...options, maxHelpers: 2 })
  running.add(job)
  const stop = () => job.terminate()
  signal?.addEventListener('abort', stop, { once: true })
  child.once('close', () => {
    signal?.removeEventListener('abort', stop)
    stop()
    void job.drained(2_000).finally(() => running.delete(job))
  })
  return { child, stop }
}

/** Windows does not delete an executable that is still running, so exit cleanup stops them first. */
export function stopWindowsCursorCommands() {
  for (const job of running) job.terminate()
}

export function windowsCursorEnvironment(profile: string, temp: string) {
  const data = path.join(profile, 'AppData')
  return {
    SystemRoot: systemRoot(),
    PATH: path.join(systemRoot(), 'System32'),
    USERPROFILE: profile,
    APPDATA: data,
    LOCALAPPDATA: data,
    TEMP: temp,
    TMP: temp,
    // Windows PowerShell indexes every installed module before its first command. Without a place to
    // keep that index, a computer with many modules exceeds Grok Build's 15 seconds per encryption.
    PSModuleAnalysisCachePath: path.join(data, 'powershell-modules'),
    // Appraise opens the link itself, so Grok Build stays confined during sign-in.
    NO_OPEN_BROWSER: '1',
    CURSOR_CLI_DPOP_LOGIN: '0',
  }
}

// Windows PowerShell quits without an error when it has no console, so Node starts it, as Grok Build does.
const powerShellHost = `
const { spawnSync } = require('node:child_process')
const [shell, script] = process.argv.slice(1)
const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
process.exitCode = spawnSync(shell, args, { windowsHide: true, stdio: 'inherit' }).status ?? 1
`

export async function runConfinedPowerShell(
  script: string,
  options: { cwd: string; env: NodeJS.ProcessEnv },
  signal?: AbortSignal,
  input = '',
) {
  const shell = systemTool('WindowsPowerShell\\v1.0\\powershell.exe')
  const { child } = startWindowsCursorCommand(process.execPath, ['-e', powerShellHost, shell, script], options, signal)
  const closed = new Promise(resolve => child.once('close', resolve))
  child.stderr.resume()
  child.stdin.on('error', () => undefined)
  child.stdin.end(input)
  const output = await text(child.stdout)
  await closed
  return output
}

// Half of the time that Grok Build allows for each encryption.
const promptMs = 7_500

// The same system call that Grok Build uses. PowerShell saves its module index ten seconds after building it.
const encryptionCheck = `
$ErrorActionPreference = 'Stop'
$timer = [Diagnostics.Stopwatch]::StartNew()
Add-Type -AssemblyName System.Security
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$sealed = [Security.Cryptography.ProtectedData]::Protect([byte[]](1, 2, 3), $null, $scope)
$opened = [Security.Cryptography.ProtectedData]::Unprotect($sealed, $null, $scope)
$elapsed = $timer.ElapsedMilliseconds
if ($elapsed -gt ${promptMs}) { Start-Sleep 12 }
[Console]::Out.Write(($opened -join ',') + ';' + $elapsed)
`

/** Refuse a sign-in that Grok Build could not encrypt in time, because it would save a readable one instead. */
export async function verifyWindowsEncryption(
  options: { cwd: string; env: NodeJS.ProcessEnv },
  signal?: AbortSignal,
  timeout = 120_000,
) {
  const deadline = AbortSignal.timeout(timeout)
  const limited = signal ? AbortSignal.any([signal, deadline]) : deadline
  // A slow first run builds the index, so the next one shows whether encryption is now quick enough.
  for (let attempt = 0; attempt < 3; attempt++) {
    const reply = await runConfinedPowerShell(encryptionCheck, options, limited)
    const elapsed = reply.match(/^1,2,3;(\d+)$/)?.[1]
    if (!elapsed) break
    if (Number(elapsed) <= promptMs) return
  }
  throw new Error('Windows could not encrypt a Grok Build sign-in.')
}

const signInDirectory = (profile: string) => path.join(profile, 'AppData', 'Cursor')

async function profileDirectory() {
  const storage = await cursorPrivateDirectory(path.join(await realpath(homedir()), '.appraise-cursor'))
  return path.join(storage, 'profile')
}

export async function windowsCursorHasSignIn() {
  return lstat(path.join(signInDirectory(await profileDirectory()), 'auth.dpapi')).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  )
}

// Beside the encrypted sign-in, Grok Build notes where it is stored or that a sign-out is unfinished.
const markers = new Set(['storedIn', 'signedOut'])

async function holdsOnlyMarkers(filename: string) {
  try {
    const stored = JSON.parse(await readFile(filename, 'utf8'))
    return Object.keys(stored).every(key => markers.has(key))
  } catch {
    return false
  }
}

/**
 * Grok Build encrypts the sign-in for the Windows account, but writes it in the clear if that fails.
 * Remove such a copy, which leaves the account signed out instead of readable.
 */
export async function removePlaintextSignIn(profile: string) {
  const directory = signInDirectory(profile)
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of names) {
    if (!name.startsWith('auth.json') || name.endsWith('.lock')) continue
    const filename = path.join(directory, name)
    if (!(await holdsOnlyMarkers(filename))) await rm(filename, { force: true, maxRetries: 5 })
  }
}

export async function withWindowsCursorProfile<T>(run: (profile: string) => Promise<T>) {
  const profile = await cursorPrivateDirectory(await profileDirectory(), { writableAtLowIntegrity: true })
  await mkdir(signInDirectory(profile), { recursive: true })
  await removePlaintextSignIn(profile)
  try {
    return await run(profile)
  } finally {
    await removePlaintextSignIn(profile)
  }
}

function openInBrowser(link: string) {
  return new Promise<void>((resolve, reject) => {
    const opener = spawn(systemTool('rundll32.exe'), ['url.dll,FileProtocolHandler', link], {
      detached: true,
      stdio: 'ignore',
    })
    opener.once('error', reject)
    opener.once('spawn', () => {
      opener.unref()
      resolve()
    })
  })
}

/** Open the sign-in page that Grok Build prints. Only the vendor's own page is ever opened. */
export function openWindowsSignInPage(
  { child, stop }: { child: ChildProcessWithoutNullStreams; stop: () => void },
  onOpen?: () => void,
  open = openInBrowser,
) {
  let output = ''
  const read = (chunk: Buffer) => {
    output += chunk
    const link = output.match(signInLink)?.[0]
    if (!link) return
    child.stdout.off('data', read)
    open(link).then(onOpen, stop)
  }
  child.stdout.on('data', read)
}
