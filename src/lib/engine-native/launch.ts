import {
  readSessionManifest,
  sessionIdentityEnvironment,
  type NativeSessionIdentityGrant,
} from './native-session-artifact-support'
import {
  readNativeApiClientManifest,
  apiClientIdentityEnvironment,
  type NativeApiClientGrant,
} from './native-api-client-contract'
import { DIRECT_SESSION_POLICY } from './direct-session'
import { nativeHttpsOwnedPolicy, nativeDirectHttpsPolicy } from './managed-policy-scope'
import { ownedNativeTargetScope } from '@/services/engine-native/managed-https-admission'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnOwnedProcessGroup, stopOwnedProcessGroup } from '@/lib/process/owned-process-stop'
import type { SpawnedProcess } from '@/lib/process/task-spawner'
import type { EngineNativeArtifactRepository } from './repository'
import { hasNativeCredentialLoginSource } from './credential-login-scope'
import { hasManagedNativePolicy, hasNativeCredentialProtection, type NativeEngine } from './artifact'
import { independentNativeTargetUrl } from './independent-target'
import type { materializeRetainedNativeArtifact } from './materialize'

export type NativeCancellationControl = { groupId: number; requestCancellation: () => Promise<void> }
export class NativeQualificationCancelled extends Error {
  constructor(readonly closure: Awaited<ReturnType<typeof stopOwnedProcessGroup>> | null) {
    super('Native qualification cancelled.')
  }
}
type Materialized = Awaited<ReturnType<typeof materializeRetainedNativeArtifact>>
const digest = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const runtimeFields = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'PLAYWRIGHT_BROWSERS_PATH',
  'CHROME_BIN',
  'CHROMEDRIVER_PATH',
] as const

async function awaitExit(spawned: SpawnedProcess, timeoutMs: number) {
  if (!spawned.isRunning) return
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Native runner exceeded the allowed duration.'))
    }, timeoutMs)
    const finish = () => {
      cleanup()
      resolve()
    }
    const cleanup = () => {
      clearTimeout(timer)
      spawned.process.off('exit', finish)
    }
    spawned.process.once('exit', finish)
    if (!spawned.isRunning) finish()
  })
}

/**
 * Native launch adapter for a reserved, provider-free loopback qualification.
 * It consumes only already prepared, verified artifact files; no compiler or
 * npm installation is invoked here. The caller owns the TestRun admission,
 * dependency preparation, attempt receipt and later result persistence.
 *
 * Managed production/Journey launch is intentionally not admitted by this
 * qualification adapter. Its exact owned fixture scope must be configured.
 */
export async function launchMaterializedNativeQualification(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  engine: NativeEngine
  artifactHash: string
  materialized: Materialized
  baseUrl: string
  approvedFixtureOrigin: string
  tlsTrustHash?: string
  directHttps?: boolean
  directSession?: boolean
  approvedIndependentTarget?: string
  allowIndependentChanges?: boolean
  timeoutMs?: number
  /** Explicitly allowed only on the approved owned synthetic fixture. */
  allowFixtureChanges?: boolean
  enforceManagedPolicy?: boolean
  permission?: { socketPath: string; token: string; waitMs: number }
  credential?: { socketPath: string; token: string; environmentId: string; login?: boolean }
  /** Explicit approval of exact retained identity references by the owning independent-run UI. */
  sessionIdentities?: NativeSessionIdentityGrant
  apiClientIdentities?: NativeApiClientGrant
  onControl?: (control: NativeCancellationControl) => Promise<void>
}) {
  const windows = process.platform === 'win32'
  if (
    windows &&
    (process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION !== '1' ||
      (!input.enforceManagedPolicy && !input.approvedIndependentTarget) ||
      input.allowFixtureChanges ||
      input.permission ||
      input.credential)
  )
    throw Error(
      'Native Windows qualification requires an exact reviewed independent target or managed read-only fixture.',
    )
  const target = new URL(input.baseUrl)
  if (input.tlsTrustHash) {
    const owned = await ownedNativeTargetScope(input.baseUrl)
    if (
      !owned.https ||
      owned.trustHash !== input.tlsTrustHash ||
      Boolean(owned.direct) !== Boolean(input.directHttps) ||
      Boolean(owned.https && owned.session) !== Boolean(input.directSession) ||
      owned.origin !== input.approvedFixtureOrigin ||
      !input.enforceManagedPolicy ||
      input.approvedIndependentTarget ||
      input.credential
    )
      throw Error('Native managed HTTPS exact trust changed before browser launch.')
  }

  if (input.directSession && !input.directHttps) throw Error('Direct session requires reviewed direct HTTPS admission.')
  if (input.directHttps && !input.tlsTrustHash) throw Error('Direct HTTPS requires reviewed trust.')
  if (input.allowIndependentChanges && !input.approvedIndependentTarget)
    throw Error('Independent data changes require exact reviewed target admission.')
  if (input.approvedIndependentTarget) {
    if (
      input.allowFixtureChanges ||
      input.enforceManagedPolicy ||
      input.permission ||
      input.credential ||
      independentNativeTargetUrl(input.approvedIndependentTarget, true) !== target.href ||
      target.origin !== input.approvedFixtureOrigin
    )
      throw Error('Native standard independent launch requires its exact reviewed anonymous target.')
  } else if (
    (target.protocol !== 'http:' && !(target.protocol === 'https:' && input.tlsTrustHash)) ||
    (!input.directHttps && !['127.0.0.1', '[::1]'].includes(target.hostname)) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.origin !== input.approvedFixtureOrigin
  )
    throw Error('Native qualification runs only on their exact anonymous owned loopback fixture.')
  if (
    input.permission &&
    (!input.enforceManagedPolicy ||
      !input.allowFixtureChanges ||
      !/^\/[a-zA-Z0-9._/ -]{1,200}$/.test(input.permission.socketPath) ||
      !/^[a-f0-9]{64}$/.test(input.permission.token) ||
      !Number.isInteger(input.permission.waitMs) ||
      input.permission.waitMs < 200 ||
      input.permission.waitMs > 600000)
  )
    throw Error('Native request permission requires exact owned fixture admission.')
  if (
    input.credential &&
    ((input.engine === 'playwright' || input.credential.login ? !input.permission : !!input.permission) ||
      !input.enforceManagedPolicy ||
      !input.allowFixtureChanges ||
      target.hostname !== '127.0.0.1' ||
      !/^\/[a-zA-Z0-9._/ -]{1,200}$/.test(input.credential.socketPath) ||
      !/^[a-f0-9]{64}$/.test(input.credential.token) ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(input.credential.environmentId))
  )
    throw Error('Native credential execution requires exact owned fixture admission.')
  const retained = await input.repository.read(input)
  const { artifact } = retained
  const sessionResources = readSessionManifest(artifact.files)
  if (
    sessionResources &&
    (!input.sessionIdentities ||
      windows ||
      !input.approvedIndependentTarget ||
      !input.allowIndependentChanges ||
      input.enforceManagedPolicy ||
      input.permission ||
      input.credential)
  )
    throw Error(
      'Native session resources require separately approved identities on their exact ordinary independent fixture.',
    )
  if (!sessionResources && input.sessionIdentities) throw Error('Unexpected native session identity grant.')
  const apiClients = readNativeApiClientManifest(artifact.files)
  if (
    Boolean(apiClients) !== Boolean(input.apiClientIdentities) ||
    (apiClients &&
      (windows ||
        !input.approvedIndependentTarget ||
        !input.allowIndependentChanges ||
        input.enforceManagedPolicy ||
        input.permission ||
        input.credential ||
        sessionResources ||
        artifact.files.some(f => f.path === 'native-session-manifest.json')))
  )
    throw Error('Credential-bound API launch requires the exact private reviewed independent grant.')
  const apiClientEnv = apiClients
    ? apiClientIdentityEnvironment(
        { projectId: input.projectId, artifactHash: input.artifactHash, baseUrl: input.baseUrl },
        apiClients,
        input.apiClientIdentities!,
      )
    : {}
  if (
    input.enforceManagedPolicy &&
    (!hasManagedNativePolicy(artifact) ||
      artifact.extensions?.length ||
      (!input.directHttps && target.hostname !== '127.0.0.1'))
  )
    throw Error('Retained source lacks qualified managed origin policy for this fixture.')
  if (
    input.materialized.artifactHash !== input.artifactHash ||
    input.materialized.engine !== input.engine ||
    input.materialized.executableHash !== artifact.executableHash
  )
    throw Error('Materialized native execution does not match its retained artifact.')
  if (input.credential && (!hasNativeCredentialProtection(artifact) || artifact.cases.length !== 1))
    throw Error('Retained source lacks qualified managed credential protection.')
  if (input.credential?.login && !hasNativeCredentialLoginSource(artifact))
    throw Error('Retained source lacks qualified credential login redirect protection.')
  const root = await realpath(input.materialized.root)
  for (const file of artifact.files) {
    const resolved = await realpath(path.join(root, file.path))
    if (
      !resolved.startsWith(root + path.sep) ||
      !(await stat(resolved)).isFile() ||
      digest(await readFile(resolved)) !== file.hash
    )
      throw Error('Materialized native source changed before execution.')
  }
  if (!artifact.files.some(file => file.path === 'lifecycle.cjs'))
    throw Error('Native artifact lacks the qualified browser lifecycle helper.')
  // Engine dependency preparation is a separate setup step. The selected
  // version must be installed from the artifact's own dependency lockfile.
  const pkg = JSON.parse(artifact.files.find(f => f.path === 'package.json')!.source)
  const wanted = input.engine === 'playwright' ? '@playwright/test' : 'selenium-webdriver'
  const version = { ...pkg.dependencies, ...pkg.devDependencies }[wanted]
  const packagePath = await realpath(path.join(root, 'node_modules', wanted, 'package.json'))
  if (
    !packagePath.startsWith(path.join(root, 'node_modules') + path.sep) ||
    JSON.parse(await readFile(packagePath, 'utf8')).version !== version
  )
    throw Error('Install the exact native engine dependency from this artifact lockfile before running.')
  const cli = input.engine === 'playwright' ? path.join(path.dirname(packagePath), 'cli.js') : undefined
  const argv = cli ? [cli, ...artifact.entrypoint.slice(1)] : artifact.entrypoint.slice(1)
  const env: Record<string, string> = { APPRAISE_BASE_URL: target.href, ...apiClientEnv }
  if (sessionResources)
    Object.assign(
      env,
      sessionIdentityEnvironment(
        { projectId: input.projectId, artifactHash: input.artifactHash, baseUrl: target.href },
        sessionResources,
        input.sessionIdentities!,
      ),
    )
  if (input.allowFixtureChanges === true || input.allowIndependentChanges === true) env.APPRAISE_ALLOW_CHANGES = 'true'
  if (input.enforceManagedPolicy) env.APPRAISE_NATIVE_POLICY = '1'
  if (input.directHttps) {
    env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY = nativeDirectHttpsPolicy
    if (input.directSession) env.APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY = DIRECT_SESSION_POLICY
    env.APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH = input.tlsTrustHash!
    if (process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE)
      env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE = process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE
    if (target.hostname === '127.0.0.1') env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK = '1'
  } else if (input.tlsTrustHash) {
    env.APPRAISE_NATIVE_HTTPS_POLICY = nativeHttpsOwnedPolicy
    env.APPRAISE_NATIVE_HTTPS_DIRECTORY = process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY!
    env.APPRAISE_NATIVE_HTTPS_TRUST_HASH = input.tlsTrustHash
  }

  if (input.permission) {
    env.APPRAISE_NATIVE_PERMISSION_MODE = 'per-request-v1'
    env.APPRAISE_NATIVE_PERMISSION_SOCKET = input.permission.socketPath
    env.APPRAISE_NATIVE_PERMISSION_TOKEN = input.permission.token
    env.APPRAISE_NATIVE_PERMISSION_WAIT_MS = String(input.permission.waitMs)
  }

  if (input.credential) {
    env.APPRAISE_NATIVE_CREDENTIAL_MODE = 'brokered-http-loopback-v1'
    env.APPRAISE_NATIVE_CREDENTIAL_SOCKET = input.credential.socketPath
    env.APPRAISE_NATIVE_CREDENTIAL_TOKEN = input.credential.token
    env.APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID = input.credential.environmentId
  }
  for (const key of runtimeFields)
    if (
      process.env[key] &&
      !(
        input.tlsTrustHash &&
        input.engine === 'playwright' &&
        ['CHROME_BIN', 'PLAYWRIGHT_BROWSERS_PATH', 'CHROMEDRIVER_PATH'].includes(key)
      ) &&
      !(
        input.credential &&
        (key === 'PLAYWRIGHT_BROWSERS_PATH' ||
          (input.engine === 'playwright' && ['CHROME_BIN', 'CHROMEDRIVER_PATH'].includes(key)))
      )
    )
      env[key] = process.env[key]!
  if (windows) {
    env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION = '1'
    for (const key of [
      'SystemRoot',
      'ComSpec',
      'USERPROFILE',
      'LOCALAPPDATA',
      'APPDATA',
      'ProgramFiles',
      'ProgramData',
      'WINDIR',
    ])
      if (process.env[key]) env[key] = process.env[key]!
  }
  // This bounded fixture qualification does not auto-grant data-changing operations.
  const bridge = path.resolve('scripts/engine-native-browser-bridge.mjs')
  const supervisorPath = path.resolve('scripts/owned-process-supervisor.mjs')
  const cancelDirectory =
    input.onControl || windows ? await mkdtemp(path.join(tmpdir(), 'appraise-native-cancel-')) : null
  let cancelled = false
  let controlClosed = false
  let notifyCancel: (() => void) | undefined
  const cancelEvent = new Promise<void>(resolve => {
    notifyCancel = resolve
  })
  if (cancelDirectory) env.APPRAISE_NATIVE_CANCEL_FILE = path.join(cancelDirectory, 'requested')
  try {
    const spawned = await spawnOwnedProcessGroup(process.execPath, [bridge, process.execPath, ...argv], {
      supervisorPath,
      cwd: root,
      env,
      streamLogs: false,
      captureOutput: true,
      requireRuntimeBrowserClose: true,
    })
    try {
      if (input.onControl) {
        if (!spawned.pid || !cancelDirectory) throw Error('Native cancellation control has no owned process identity.')
        await input.onControl({
          groupId: spawned.pid,
          requestCancellation: async () => {
            if (cancelled || controlClosed) return
            try {
              await writeFile(path.join(cancelDirectory, 'requested'), 'cancel', { mode: 0o600 })
            } catch (error) {
              if (controlClosed) return
              throw error
            }
            cancelled = true
            notifyCancel?.()
          },
        })
      }
      await Promise.race([
        awaitExit(spawned, input.timeoutMs ?? 120000),
        cancelEvent.then(() => awaitExit(spawned, 12000)),
      ])
    } catch (error) {
      const closure = await stopOwnedProcessGroup(spawned)
      if (cancelled) throw new NativeQualificationCancelled(closure)
      throw error
    }
    const closure = await stopOwnedProcessGroup(spawned)
    if (cancelled) throw new NativeQualificationCancelled(closure)
    if (closure.runtimeBrowserCleanup !== 'CLOSE_ACKNOWLEDGED')
      throw Error('The native runner did not prove an actual browser closed.')
    for (const file of artifact.files)
      if (digest(await readFile(path.join(root, file.path))) !== file.hash)
        throw Error('Retained native test source changed while the runner was executing.')
    const reportText =
      input.engine === 'playwright'
        ? await readFile(path.join(root, 'test-results/report.json'), 'utf8')
        : spawned.output.stdout.join('')
    if (Buffer.byteLength(reportText) > 20 * 1024 * 1024)
      throw Error('Native report exceeded the bounded evidence size.')
    return {
      artifactHash: retained.artifactHash,
      executableHash: artifact.executableHash,
      engine: artifact.engine,
      exitCode: spawned.exitCode,
      reportText,
      closure,
      reportHash: digest(Buffer.from(reportText)),
    }
  } finally {
    controlClosed = true
    if (cancelDirectory) await rm(cancelDirectory, { recursive: true, force: true })
  }
}
