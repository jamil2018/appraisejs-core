import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, readdir, realpath, rename, rm, unlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { createWindowsPrivateDirectory, isWindowsPrivate } from '@/lib/windows/private-storage'
import { spawnConfinedWindowsProcess } from '@/lib/windows/process-job'
import { markChat } from '@/services/conversation/chat-reply-progress'

import {
  absoluteExecutable,
  assertClaudeCodeJourneyRequest,
  claudePrivateDirectory,
  type ClaudeCodeCli,
  type ClaudeCodeCommand,
  ClaudeCodeJourneyFailure,
  ClaudeCodeLegacyCredentialError,
  type ClaudeCodeReply,
  type ClaudeCodeRunOptions,
  credentialsFile,
  journeyArguments,
  maxImageBytes,
  maxOutputBytes,
  modelListRequest,
  type OwnedJourneyProcess,
  plaintextCredentials,
  printIsolation,
  profileDirectory,
  requiredOptions,
  runCommand,
  runOwnedJourneyCommand,
  sha256,
} from './claude-code-cli'
import { openClaudeCodeJourneyEgress, openClaudeCodeLookupEgress } from './claude-code-egress'
import { checkClaudeExecutable, hashClaudeExecutable } from './claude-executable-digest'

// Windows has no sandbox-exec. A confined process cannot start programs or write outside its own
// directories, because the kernel refuses. Reading other files and connecting without the relay are
// not blocked by the system here: tools stay off and the proxy is set, as on macOS, but Claude Code
// itself has to respect both.
const execute = promisify(execFile)
const publisher = /(?:^|, )O="Anthropic, PBC"(?:, |$)/
const signerCommand =
  "$s = Get-AuthenticodeSignature -LiteralPath $env:APPRAISE_IMAGE; if ($s.Status -eq 'Valid') { $s.SignerCertificate.Subject }"

type Image = { executable: string; pin?: string }

function systemEnvironment() {
  const SystemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  return { NODE_ENV: process.env.NODE_ENV, SystemRoot, PATH: path.join(SystemRoot, 'System32') }
}

async function resolveImage(): Promise<Image | undefined> {
  try {
    const configured = process.env.APPRAISE_CLAUDE_CODE_EXECUTABLE
    const digest = process.env.APPRAISE_CLAUDE_CODE_SHA256
    const pin = digest === undefined ? undefined : sha256.parse(digest)
    const filename = configured ?? (pin ? undefined : path.join(homedir(), '.local', 'bin', 'claude.exe'))
    return { executable: await realpath(absoluteExecutable.parse(filename)), pin }
  } catch {
    // Missing installations and invalid overrides leave the runtime unavailable.
  }
}

async function imageDigest(executable: string) {
  return checkClaudeExecutable(executable, await hashClaudeExecutable(executable, maxImageBytes))
}

async function assertSigned(executable: string) {
  const system = systemEnvironment()
  const powershell = path.join(system.PATH, 'WindowsPowerShell', 'v1.0')
  const { stdout } = await execute(
    path.join(powershell, 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', signerCommand],
    {
      // A module path inherited from PowerShell 7 stops the signature command from loading.
      env: { ...system, PSModulePath: path.join(powershell, 'Modules'), APPRAISE_IMAGE: executable },
      timeout: 30_000,
      windowsHide: true,
    },
  )
  if (!publisher.test(stdout.trim())) throw new Error('Claude Code is not signed by Anthropic.')
}

// The confined process cannot write here, so it cannot replace its own executable.
async function imageDirectory() {
  const directory = path.join(await realpath(homedir()), '.appraise-claude-code-image')
  createWindowsPrivateDirectory(directory)
  if (!isWindowsPrivate(directory, 'directory')) throw new Error('The Claude Code image directory must be private.')
  return directory
}

const verified = new Set<string>()

/** Keep one verified copy per build, so an update to the installation never changes a running request. */
async function stageImage(image: Image) {
  const directory = await imageDirectory()
  const digest = await imageDigest(image.executable)
  if (image.pin && digest !== image.pin) throw new Error('Claude Code does not match its pinned digest.')
  const executable = path.join(directory, `${digest}.exe`)
  const current = await imageDigest(executable).catch(() => undefined)
  if (current !== digest) {
    const incoming = path.join(directory, `${randomUUID()}.tmp`)
    try {
      await copyFile(image.executable, incoming, constants.COPYFILE_EXCL)
      if ((await imageDigest(incoming)) !== digest) throw new Error('Claude Code changed while it was copied.')
      await rename(incoming, executable)
    } finally {
      await rm(incoming, { force: true })
    }
  }
  if (!image.pin && !verified.has(digest)) {
    await assertSigned(executable)
    const { output } = await withScratch(scratch =>
      runConfined(executable, ['--help'], { cwd: scratch, env: confinedEnvironment(scratch, scratch) }, 8_000),
    )
    const flags = new Set(output.match(/--[\w-]+/g))
    if (!requiredOptions.every(option => flags.has(option)))
      throw new Error('Claude Code lacks required managed command options.')
    verified.add(digest)
  }
  await removeOldImages(directory, digest)
  return { executable, digest }
}

async function removeOldImages(directory: string, digest: string) {
  const old = (await readdir(directory)).filter(name => /^[a-f0-9]{64}\.exe$/.test(name) && name !== `${digest}.exe`)
  // Windows refuses to delete an executable that is still running. The next check tries again.
  await Promise.all(old.map(name => unlink(path.join(directory, name)).catch(() => undefined)))
}

async function withScratch<T>(run: (scratch: string) => Promise<T>) {
  const scratch = path.join(await realpath(tmpdir()), `appraise-claude-${randomUUID()}`)
  await claudePrivateDirectory(scratch)
  try {
    return await run(scratch)
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
  }
}

function confinedEnvironment(profile: string, scratch: string) {
  return {
    ...systemEnvironment(),
    USERPROFILE: homedir(),
    USERNAME: process.env.USERNAME,
    APPDATA: scratch,
    LOCALAPPDATA: scratch,
    TEMP: scratch,
    TMP: scratch,
    CLAUDE_CONFIG_DIR: profile,
    CLAUDE_CODE_TMPDIR: scratch,
    // Without this, Claude Code can keep its sign-in in a readable file instead.
    CLAUDE_CODE_FORCE_WINDOWS_CREDMAN: '1',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
}

// Sign-in opens the default browser, which needs its own profile and must outlive Claude Code.
function signInEnvironment(profile: string, scratch: string) {
  const { APPDATA, LOCALAPPDATA, ProgramData, ProgramFiles, SystemDrive, COMSPEC, PATHEXT } = process.env
  const browser = { APPDATA, LOCALAPPDATA, ProgramData, ProgramFiles, SystemDrive, COMSPEC, PATHEXT }
  return { ...confinedEnvironment(profile, scratch), ...browser }
}

function startConfined(executable: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
  const { child, job } = spawnConfinedWindowsProcess(executable, args, options)
  return { child, stop: () => job.terminate(), drained: () => job.drained(2_000) } satisfies OwnedJourneyProcess
}

function runConfined(
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
  timeout: number,
  input?: string,
): Promise<ClaudeCodeReply> {
  options.signal?.throwIfAborted()
  const { child, stop } = startConfined(executable, args, options)
  return new Promise((resolve, reject) => {
    let output = ''
    let interrupted = false
    const interrupt = () => {
      interrupted = true
      stop()
    }
    const timer = setTimeout(interrupt, timeout)
    options.signal?.addEventListener('abort', interrupt, { once: true })
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      output += part
      if (output.length > maxOutputBytes) interrupt()
    })
    child.stderr.resume()
    child.stdin.on('error', () => undefined)
    child.stdin.end(input)
    child.once('close', exitCode => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', interrupt)
      if (interrupted || exitCode === null)
        reject(new Error('The Claude Code process did not return a complete reply.'))
      else resolve({ exitCode, output })
    })
  })
}

/**
 * Hold the name of Claude Code's plaintext sign-in file with an empty directory. If Credential Manager
 * refuses a save, the fallback write fails and the sign-in is reported as incomplete.
 */
async function blockPlaintextCredentials(profile: string, command: ClaudeCodeCommand) {
  const { filename, info } = await plaintextCredentials(profile)
  if (info?.isDirectory()) return
  if (info && command !== 'logout')
    throw new ClaudeCodeLegacyCredentialError('The Claude Code profile has a plaintext credential.')
  if (info) await unlink(filename)
  await mkdir(filename)
}

/** An atomic save writes a sibling file before it renames. Remove one that the block left behind. */
async function removePlaintextRemnants(profile: string) {
  const entries = await readdir(profile, { withFileTypes: true })
  const remnants = entries.filter(entry => !entry.isDirectory() && entry.name.includes(credentialsFile))
  await Promise.all(remnants.map(entry => rm(path.join(profile, entry.name), { force: true })))
}

async function runAccountCommand(
  command: 'status' | 'login' | 'logout',
  executable: string,
  profile: string,
  scratch: string,
  options: ClaudeCodeRunOptions,
) {
  const { signal } = options
  if (command === 'login')
    return runCommand(
      executable,
      ['auth', 'login'],
      { cwd: scratch, env: signInEnvironment(profile, scratch), timeout: 5 * 60_000, signal },
      undefined,
      false,
      options.onLoginLaunch,
    )
  if (command === 'status') markChat('accountCheckStart')
  try {
    const env = confinedEnvironment(profile, scratch)
    const reply = await runConfined(executable, ['auth', command], { cwd: scratch, env, signal }, 10_000)
    if (command === 'status' && JSON.parse(reply.output).configDirectory !== profile)
      throw new Error('Claude Code did not use the private Appraise profile.')
    return reply
  } finally {
    if (command === 'status') markChat('accountCheckEnd')
  }
}

type Egress = Awaited<ReturnType<typeof openClaudeCodeLookupEgress>>

function requestRuntime(profile: string, scratch: string, egress: Egress, signal?: AbortSignal) {
  const env = {
    ...confinedEnvironment(profile, scratch),
    HTTPS_PROXY: egress.proxy,
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  }
  return { cwd: scratch, env, signal }
}

async function runJourney(executable: string, profile: string, scratch: string, options: ClaudeCodeRunOptions) {
  const { nativeSession, reportJourneyProgress, onChatText } = options
  const egress = await openClaudeCodeJourneyEgress()
  const runtime = requestRuntime(profile, scratch, egress, options.signal)
  const reply = await runOwnedJourneyCommand(
    executable,
    journeyArguments(options.journeySchema, options),
    { ...runtime, cwd: nativeSession?.cwd ?? scratch, reportJourneyProgress, onChatText },
    nativeSession?.input ?? options.input!,
    startConfined,
  )
    .catch(error => error as Error)
    .finally(() => egress.close())
  if (egress.idleTimedOut) throw new ClaudeCodeJourneyFailure('PROXY_IDLE_TIMEOUT')
  if (reply instanceof Error) throw reply
  return reply
}

const modelListArguments = [
  '--print',
  '--verbose',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  ...printIsolation,
  '--no-session-persistence',
]

async function runLookup(
  command: 'lookup' | 'models',
  executable: string,
  profile: string,
  scratch: string,
  options: ClaudeCodeRunOptions,
) {
  const egress = await openClaudeCodeLookupEgress()
  const runtime = requestRuntime(profile, scratch, egress, options.signal)
  try {
    return command === 'models'
      ? await runConfined(executable, modelListArguments, runtime, 8_000, modelListRequest)
      : await runConfined(executable, [...(options.lookupArgs ?? [])], runtime, 40_000, options.input)
  } finally {
    egress.close()
  }
}

function runCommandIn(
  scratch: string,
  command: ClaudeCodeCommand,
  executable: string,
  profile: string,
  options: ClaudeCodeRunOptions,
) {
  if (command === 'journey') return runJourney(executable, profile, scratch, options)
  if (command === 'lookup' || command === 'models') return runLookup(command, executable, profile, scratch, options)
  return runAccountCommand(command, executable, profile, scratch, options)
}

export async function resolveWindowsClaudeCodeCli(): Promise<ClaudeCodeCli | undefined> {
  const image = await resolveImage()
  const staged = image && (await stageImage(image).catch(() => undefined))
  if (!staged) return undefined
  return {
    executableSha256: staged.digest,
    async run(command, options = {}) {
      options.signal?.throwIfAborted()
      if (command === 'journey') assertClaudeCodeJourneyRequest(options.input, options.journeySchema)
      if (options.nativeSession) assertClaudeCodeJourneyRequest(options.nativeSession.input, options.journeySchema)
      if ((await imageDigest(staged.executable)) !== staged.digest)
        throw new Error('Claude Code executable verification failed.')
      const profile = await profileDirectory()
      await blockPlaintextCredentials(profile, command)
      try {
        return await withScratch(scratch => runCommandIn(scratch, command, staged.executable, profile, options))
      } finally {
        await removePlaintextRemnants(profile)
      }
    },
  }
}
