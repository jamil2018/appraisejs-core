import { markChat } from '@/services/conversation/chat-reply-progress'
import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, rmSync } from 'node:fs'
import { copyFile, lstat, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { arch, homedir, platform, tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

import { openProviderLookupEgress } from './claude-code-egress'
import {
  type CursorPlatform,
  cursorReleaseArchitecture,
  downloadCursorRelease,
  maxCursorArchiveBytes,
  resolveCursorRelease,
} from './cursor-cli-release'
import { startCursorCommand } from './cursor-process'
import {
  openWindowsSignInPage,
  runWindowsTar,
  startWindowsCursorCommand,
  stopWindowsCursorCommands,
  verifyWindowsEncryption,
  windowsCursorEnvironment,
  windowsCursorHasSignIn,
  withWindowsCursorProfile,
} from './cursor-cli-windows'
import { cursorPrivateDirectory, isCursorPrivate, withEncryptedCursorProfile } from './cursor-profile'

const execute = promisify(execFile)
const maxOutputBytes = 256 * 1024
const sandboxExecutable = '/usr/bin/sandbox-exec'
const lookupMaxConnections = 32
const releaseRefreshMs = 6 * 60 * 60_000
const releaseRetryMs = 30_000
const journeyRelayIdleMs = 195_000

// Grok Build's documented agent and authentication endpoints. MCPs, web fetches,
// background agents, updates, and telemetry cannot use the lookup relay.
const lookupDestinations = new Set([
  'api2.cursor.sh',
  'api5.cursor.sh',
  'agent.api5.cursor.sh',
  'agentn.api5.cursor.sh',
  'agent.us.api5.cursor.sh',
  'agentn.us.api5.cursor.sh',
  'agent.global.api5.cursor.sh',
  'agentn.global.api5.cursor.sh',
  'authenticate.cursor.sh',
  'prod.authentication.cursor.sh',
  'authentication.cursor.sh',
  'cursor.com',
])

const privateFiles = `(deny file-read-data file-write*)
(allow file-read-data
  (literal "/")
  (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share/icu")
  (subpath "/Library/Apple/System/Library") (subpath "/private/var/db/dyld")
  (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf")
  (literal "/private/etc/localtime") (subpath "/private/var/db/timezone")
  (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom")
  (subpath (param "BUNDLE")) (subpath (param "PROFILE")) (subpath (param "SCRATCH")))
(allow file-write*
  (literal "/dev/null")
  (subpath (param "PROFILE")) (subpath (param "SCRATCH")))`

const authSandbox = `(version 1)
(allow default)
(deny process-exec)
(allow process-exec (literal (param "NODE")) (literal "/usr/bin/open"))
${privateFiles}
(allow file-read-data (literal "/usr/bin/open"))`

const lookupSandbox = `(version 1)
(allow default)
(deny process-exec)
(allow process-exec (literal (param "NODE")))
(deny network*)
(allow network-outbound (remote ip (param "EGRESS")))
${privateFiles}
(deny file-write* (subpath (param "WORKSPACE_CONFIG")))`

type Launch = {
  bundle: string
  args: string[]
  cwd: string
  profile: string
  env: NodeJS.ProcessEnv
  /** A lookup reaches the network through this relay only. Other commands connect directly. */
  lookup?: { egressPort: number; workspaceConfig: string }
}

const onWindows = () => platform() === 'win32'

function startOnMac(sandbox: string, { bundle, args, cwd, profile, env, lookup }: Launch, signal?: AbortSignal) {
  const node = path.join(bundle, 'node')
  const parameters = {
    NODE: node,
    BUNDLE: bundle,
    PROFILE: profile,
    SCRATCH: cwd,
    ...(lookup && { WORKSPACE_CONFIG: lookup.workspaceConfig, EGRESS: `localhost:${lookup.egressPort}` }),
  }
  const definitions = Object.entries(parameters).flatMap(([name, value]) => ['-D', `${name}=${value}`])
  const command = [...definitions, '-p', sandbox, node, path.join(bundle, 'index.js'), ...args]
  return startCursorCommand(process.execPath, sandboxExecutable, command, { cwd, env }, signal)
}

function start(sandbox: string, launch: Launch, signal?: AbortSignal) {
  if (!onWindows()) return startOnMac(sandbox, launch, signal)
  const { bundle, args, cwd, env } = launch
  return startWindowsCursorCommand(
    path.join(bundle, 'node.exe'),
    [path.join(bundle, 'index.js'), ...args],
    { cwd, env },
    signal,
  )
}

export type CursorAuthCommand = 'status' | 'login' | 'logout'
export type CursorAuthReply = { exitCode: number; output: string }
export type CursorCli = {
  bundleSha256?: string
  auth: (command: CursorAuthCommand, signal?: AbortSignal, onLaunch?: () => void) => Promise<CursorAuthReply>
  lookup: <T>(
    interact: (child: ChildProcessWithoutNullStreams, cwd: string) => Promise<T>,
    signal: AbortSignal,
    options?: { journey: true },
  ) => Promise<T>
}

async function verifyArchive(archive: string, expectedDigest: string) {
  const copied = await stat(archive)
  if (!copied.isFile() || copied.size <= 0 || copied.size > maxCursorArchiveBytes) {
    throw new Error('Invalid Grok Build CLI archive.')
  }
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(archive, { highWaterMark: 1024 * 1024 })) digest.update(chunk)
  if (digest.digest('hex') !== expectedDigest) throw new Error('Grok Build CLI archive verification failed.')
}

async function copyPinnedArchive(source: string, archive: string) {
  const file = await stat(source)
  if (!file.isFile() || file.size <= 0 || file.size > maxCursorArchiveBytes) {
    throw new Error('Invalid Grok Build CLI archive.')
  }
  await copyFile(source, archive, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
}

// Cache only compressed public release bytes. The digest always comes from
// current vendor metadata, and only a verified private copy reaches tar.
export async function stageCursorRelease(url: string, digest: string, archive: string, home: string) {
  const directory = await cursorPrivateDirectory(path.join(home, '.appraise-cursor-cli-cache')).catch(() => undefined)
  const cached = directory && path.join(directory, 'release.tar.gz')
  if (cached) {
    try {
      if (isCursorPrivate(cached, await lstat(cached), 'file')) {
        await copyPinnedArchive(cached, archive)
        await verifyArchive(archive, digest)
        return
      }
    } catch {
      // A missing, stale or incomplete cache cannot authorize an executable.
      await rm(archive, { force: true })
    }
  }
  await downloadCursorRelease(url, archive)
  await verifyArchive(archive, digest)
  if (!cached) return
  const staged = cached + '.' + randomUUID()
  try {
    await copyPinnedArchive(archive, staged)
    await rename(staged, cached)
  } catch {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}

function verifyTarEntries(output: string) {
  for (const entry of output.trimEnd().split('\n')) {
    const file = entry.slice(entry.lastIndexOf(' ') + 1)
    if (
      !/^[-d]/.test(entry) ||
      !/^dist-package\/(?:[A-Za-z0-9_.@+-]+\/?)*$/.test(file) ||
      file.split('/').some(part => part === '..' || part === '.')
    ) {
      throw new Error('Unexpected entry in the Grok Build CLI archive.')
    }
  }
}

// The confined Windows process cannot write to its own executable or, unlike on macOS, to its scratch folder.
async function temporaryDirectory(name: string, parent = tmpdir()) {
  const prefix = path.join(await realpath(parent), name)
  return onWindows() ? cursorPrivateDirectory(prefix + randomUUID()) : mkdtemp(prefix)
}

function removeDirectory(directory: string) {
  // Windows can hold a file for a moment after its last process has ended.
  return rm(directory, { recursive: true, force: true, ...(onWindows() && { maxRetries: 5 }) })
}

function cursorEnvironment(profile: string, config: string, temp: string): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    HOME: profile,
    CURSOR_CONFIG_DIR: config,
    CURSOR_DATA_DIR: config,
    CURSOR_INVOKED_AS: 'agent',
    NODE_DISABLE_COMPILE_CACHE: '1',
    NO_COLOR: '1',
    ...(onWindows()
      ? windowsCursorEnvironment(profile, temp)
      : {
          AGENT_CLI_CREDENTIAL_STORE: 'file',
          TMPDIR: temp,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          LANG: 'en_US.UTF-8',
        }),
  }
}

async function startAcpProbe(bundle: string, scratch: string) {
  const profile = onWindows()
    ? await cursorPrivateDirectory(path.join(scratch, 'profile'), { writableAtLowIntegrity: true })
    : scratch
  return start(
    `${authSandbox}\n(deny network*)\n(deny process-exec (literal "/usr/bin/open"))`,
    {
      bundle,
      args: ['--disable-auto-update', '--mode', 'ask', 'acp'],
      cwd: scratch,
      profile,
      env: cursorEnvironment(profile, profile, profile),
    },
    AbortSignal.timeout(onWindows() ? 30_000 : 8_000),
  )
}

async function probeCursorAcp(bundle: string) {
  // Keep the path short enough for Grok Build's local IPC socket paths.
  const scratch = await temporaryDirectory('appraise-cursor-probe-', onWindows() ? undefined : '/tmp')
  try {
    const { child, stop } = await startAcpProbe(bundle, scratch)
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
    child.on('error', error => child.stdout.destroy(error))
    child.stdin.on('error', error => child.stdout.destroy(error))
    child.stderr.resume()
    let bytes = 0
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > maxOutputBytes) child.stdout.destroy(new Error('Grok Build ACP probe exceeded its output budget.'))
    })
    const lines = createInterface({ input: child.stdout })
    try {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: 1, clientCapabilities: {} },
        })}\n`,
      )
      for await (const line of lines) {
        const reply = JSON.parse(line)
        if (reply.id !== 1) continue
        if (reply.jsonrpc === '2.0' && reply.error === undefined && reply.result?.protocolVersion === 1) return
        break
      }
      throw new Error('Unsupported Grok Build ACP protocol.')
    } finally {
      lines.close()
      stop()
      await closed
    }
  } finally {
    await removeDirectory(scratch)
  }
}

function runTar(args: string[]) {
  if (onWindows()) return runWindowsTar(args)
  return execute('/usr/bin/tar', args, {
    maxBuffer: 1024 * 1024,
    timeout: 30_000,
    encoding: 'utf8',
    env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin', LC_ALL: 'C' },
  }).then(({ stdout }) => stdout)
}

async function unpackBundle(archive: string, bundle: string) {
  verifyTarEntries(await runTar(['-tvf', archive]))
  await runTar(['-xf', archive, '--strip-components', '1', '-C', bundle])
  await rm(archive)
  const node = await lstat(path.join(bundle, onWindows() ? 'node.exe' : 'node'))
  const entry = await lstat(path.join(bundle, 'index.js'))
  // Windows has no executable bit.
  if (!node.isFile() || !entry.isFile() || !(onWindows() || node.mode & 0o100))
    throw new Error('Invalid Grok Build CLI entry point.')
}

async function stageBundle(
  image: { kind: 'pinned'; source: string; digest: string } | { kind: 'release'; url: string; digest: string },
) {
  const bundle = await temporaryDirectory('appraise-cursor-bundle-')
  const archive = path.join(bundle, 'cursor-release')
  try {
    if (image.kind === 'release') {
      await stageCursorRelease(image.url, image.digest, archive, homedir())
    } else {
      await copyPinnedArchive(image.source, archive)
      await verifyArchive(archive, image.digest)
    }
    await unpackBundle(archive, bundle)
    if (image.kind === 'release') await probeCursorAcp(bundle)
    return bundle
  } catch (error) {
    await removeDirectory(bundle)
    throw error
  }
}

type StagedBundle = { directory: string; key: string; digest: string; active: number; retired: boolean }

const platforms: Partial<Record<NodeJS.Platform, CursorPlatform>> = { darwin: 'darwin', win32: 'windows' }

function cursorSource() {
  const system = platforms[platform()]
  if (!system) return
  const source = process.env.APPRAISE_CURSOR_CLI_ARCHIVE
  const digest = process.env.APPRAISE_CURSOR_CLI_SHA256
  if (source !== undefined || digest !== undefined) {
    if (source && path.isAbsolute(source) && digest && /^[a-f0-9]{64}$/.test(digest)) {
      return { kind: 'pinned' as const, source, digest }
    }
  } else {
    const architecture = cursorReleaseArchitecture(arch())
    if (architecture) return { kind: 'release' as const, system, architecture }
  }
}

export async function cursorCanConnectWithoutProfile() {
  if (cursorSource()?.kind !== 'release') return false
  if (onWindows()) return !(await windowsCursorHasSignIn())
  try {
    await lstat(path.join(homedir(), '.appraise-cursor', 'encrypted-profile'))
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

function createBundleResolver() {
  let current: StagedBundle | undefined
  let pending: Promise<StagedBundle | undefined> | undefined
  let checkedSource = ''
  let expiresAt = 0
  let ready = false
  const directories = new Set<string>()
  process.once('exit', () => {
    if (onWindows()) stopWindowsCursorCommands()
    for (const directory of directories) {
      try {
        rmSync(directory, { recursive: true, force: true, ...(onWindows() && { maxRetries: 5 }) })
      } catch {
        // The verified stages are private to the local OS user.
      }
    }
  })

  async function discard(bundle: StagedBundle) {
    if (!bundle.retired || bundle.active) return
    await removeDirectory(bundle.directory)
      .then(() => directories.delete(bundle.directory))
      .catch(() => undefined)
  }

  async function resolveBundle(): Promise<StagedBundle | undefined> {
    const source = cursorSource()
    if (!source) return
    const sourceKey = JSON.stringify(source)
    if (pending) {
      if (sourceKey === checkedSource) return pending
      await pending
      return resolveBundle()
    }
    if (sourceKey === checkedSource && Date.now() < expiresAt) return ready ? current : undefined
    checkedSource = sourceKey
    pending = (async () => {
      const image =
        source.kind === 'release'
          ? { kind: source.kind, ...(await resolveCursorRelease(source.system, source.architecture)) }
          : source
      const key = JSON.stringify(image)
      if (current?.key === key) return current
      const directory = await stageBundle(image)
      directories.add(directory)
      const previous = current
      current = { directory, key, digest: image.digest, active: 0, retired: false }
      if (previous) {
        previous.retired = true
        await discard(previous)
      }
      return current
    })()
      .catch(() => undefined)
      .then(bundle => {
        ready = Boolean(bundle)
        expiresAt = Date.now() + (bundle ? releaseRefreshMs : releaseRetryMs)
        pending = undefined
        return bundle
      })
    return pending
  }

  async function withBundle<T>(bundle: StagedBundle, run: () => Promise<T>) {
    if (bundle.retired) throw new Error('Grok Build CLI changed before the operation started.')
    bundle.active += 1
    try {
      return await run()
    } finally {
      bundle.active -= 1
      await discard(bundle)
    }
  }

  return { resolveBundle, withBundle }
}

const processState = globalThis as typeof globalThis & {
  appraiseCursorBundleResolver?: ReturnType<typeof createBundleResolver>
}
const { resolveBundle, withBundle } = (processState.appraiseCursorBundleResolver ??= createBundleResolver())

async function withCursorWorkspace<T>(
  run: (context: { cwd: string; profile: string; config: string; env: NodeJS.ProcessEnv }) => Promise<T>,
  isolateSelection = false,
) {
  markChat('profileStart')
  const withProfile = onWindows() ? withWindowsCursorProfile : withEncryptedCursorProfile
  return withProfile(async profile => {
    markChat('profileReady')
    const inProfile = { writableAtLowIntegrity: true }
    const privateTemp = await cursorPrivateDirectory(path.join(profile, '.tmp'), inProfile)
    const cwd = await temporaryDirectory('appraise-cursor-')
    let ephemeralConfig: string | undefined
    try {
      // Grok Build persists ACP model switches. Keep Journey selection private to
      // this operation while its credential store still resolves from the profile.
      if (isolateSelection) ephemeralConfig = await mkdtemp(path.join(profile, '.acp-'))
      const config = ephemeralConfig ?? (await cursorPrivateDirectory(path.join(profile, '.cursor'), inProfile))
      return await run({ cwd, profile, config, env: cursorEnvironment(profile, config, privateTemp) })
    } finally {
      await removeDirectory(cwd).catch(() => undefined)
      if (ephemeralConfig) await removeDirectory(ephemeralConfig)
    }
  })
}

// Each account check on Windows also starts Windows PowerShell to decrypt the sign-in.
function accountTimeout(command: CursorAuthCommand) {
  if (command === 'login') return 300_000
  return onWindows() ? 30_000 : 8_000
}

function collectAccountReply(child: ChildProcessWithoutNullStreams, stop: () => void, timeout: number) {
  return new Promise<CursorAuthReply>((resolve, reject) => {
    const failure = () => new Error('Grok Build CLI did not complete the account command.')
    const output: Buffer[] = []
    let bytes = 0
    let interrupted = false
    const interrupt = () => {
      interrupted = true
      stop()
    }
    const timer = setTimeout(interrupt, timeout).unref()
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > maxOutputBytes) interrupt()
      else output.push(chunk)
    })
    child.stderr.resume()
    child.once('error', () => reject(failure()))
    child.once('close', code => {
      clearTimeout(timer)
      if (interrupted || code === null) reject(failure())
      else resolve({ exitCode: code, output: Buffer.concat(output).toString('utf8') })
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end()
  })
}

// Only prepare the public executable. Profile access and login require Connect.
export function prepareCursorSignIn() {
  if (cursorSource()?.kind === 'release') void resolveBundle().catch(() => undefined)
}

export async function resolveCursorCli(): Promise<CursorCli | undefined> {
  const stage = await resolveBundle()
  if (!stage) return undefined
  const bundle = stage.directory
  return {
    bundleSha256: stage.digest,
    auth(command, signal, onLaunch) {
      return withBundle(stage, () =>
        withCursorWorkspace(async ({ cwd, env, profile }) => {
          if (command === 'login' && onWindows()) await verifyWindowsEncryption({ cwd, env }, signal)
          markChat('launch')
          const args = ['--disable-auto-update', command, ...(command === 'status' ? ['--format', 'json'] : [])]
          const started = start(authSandbox, { bundle, args, cwd, profile, env }, signal)
          if (command === 'login' && onWindows()) openWindowsSignInPage(started, onLaunch)
          else if (onLaunch) started.child.once('spawn', onLaunch)
          return collectAccountReply(started.child, started.stop, accountTimeout(command))
        }),
      )
    },
    lookup(interact, signal, options) {
      return withBundle(stage, () =>
        withCursorWorkspace(async ({ cwd, env, profile, config }) => {
          const workspaceConfig = await cursorPrivateDirectory(path.join(cwd, '.cursor'))
          const permissions = {
            allow: [],
            deny: [
              'Read(**)',
              'Read(/**)',
              `Read(${onWindows() ? path.join(profile, 'AppData', '**') : path.join(profile, '.cursor', 'auth.json')})`,
              'Write(**)',
              'Write(/**)',
              'Shell(*)',
              'WebFetch(*)',
              'Mcp(*:*)',
            ],
          }
          // Grok Build persists model selection in its private profile. The same
          // denials also live in the workspace config enforced read-only below.
          await writeFile(
            path.join(config, 'cli-config.json'),
            JSON.stringify({
              version: 1,
              editor: { vimMode: false },
              permissions,
            }),
            { mode: 0o600, flag: constants.O_CREAT | constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW },
          )
          await writeFile(path.join(workspaceConfig, 'cli.json'), JSON.stringify({ permissions }), {
            mode: 0o600,
            flag: 'wx',
          })
          const egress = await openProviderLookupEgress(
            lookupDestinations,
            lookupMaxConnections,
            options?.journey ? journeyRelayIdleMs : undefined,
          )
          try {
            signal.throwIfAborted()
            markChat('launch')
            const { child, stop } = start(
              lookupSandbox,
              {
                bundle,
                // ACP requires a trust decision before session/new. cwd is the fresh
                // Appraise scratch directory above, never the user's project.
                args: ['--disable-auto-update', '--trust', '--mode', 'ask', 'acp'],
                cwd,
                profile,
                env: { ...env, HTTP_PROXY: egress.proxy, HTTPS_PROXY: egress.proxy, NODE_USE_ENV_PROXY: '1' },
                lookup: { egressPort: egress.port, workspaceConfig },
              },
              signal,
            )
            child.stderr.resume()
            const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
            try {
              return await interact(child, cwd)
            } finally {
              stop()
              await closed
              signal.throwIfAborted()
            }
          } finally {
            egress.close()
          }
        }, options?.journey),
      )
    },
  }
}
