import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  managedWorkerModelOptions,
  type ManagedWorkerPreferences,
} from '@/lib/quality-journey/managed-worker-preferences'
import { grokJourneyDeadlineMs, type ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { markChat } from '@/services/conversation/chat-reply-progress'
import { ServiceError } from '@/services/shared/errors'
import { createCursorSessions, cursorSdkVersion, type CursorSdk } from './cursor-sdk'
import { journeyRuntimeKey, type JourneyRuntimeScope } from './journey-runtime'
import { createNativeModelCatalog } from './native-model-catalog'
import { createNativeSignIn } from './native-sign-in'

export type CursorBilling = 'browser' | 'api-key'
export type CursorConnectionStatus = {
  state: 'unavailable' | 'disconnected' | 'authorizing' | 'connected' | 'failed'
  preparing?: true
  attemptId?: string
  message?: string
  mode?: CursorBilling
}

const unavailable: CursorConnectionStatus = {
  state: 'unavailable',
  message: 'Grok Build needs Node.js 22.13+, the matching SDK platform package and default provider endpoints.',
}
const disconnected = () => new ServiceError('Connect Grok Build in AI providers before continuing.', 'CONFLICT')
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const account = z.object({
  userId: z.number().int().positive().safe().optional(),
  userEmail: z.string().email().optional(),
})

// Load the published Node entry, including its lazy chunks, outside the Next bundle.
// The SDK and platform packages are installed by the application package manager.
async function loadCursorSdk() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 13) || process.versions.bun) throw disconnected()
  const platform = process.platform + '-' + process.arch
  if (!['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64'].includes(platform)) throw disconnected()
  const load = createRequire(join(process.cwd(), 'package.json'))
  const entry = load.resolve('@cursor/sdk')
  const platformManifest = createRequire(entry).resolve('@cursor/sdk-' + platform + '/package.json')
  const native = load(platformManifest)
  await access(join(dirname(platformManifest), native.bin.rg), constants.X_OK)
  if (
    load(join(dirname(entry), '../../package.json')).version !== cursorSdkVersion ||
    native.version !== cursorSdkVersion
  )
    throw disconnected()
  const sdk: CursorSdk = load('@cursor/sdk')
  if (!sdk.Cursor?.auth?.login || !sdk.Agent?.create || !sdk.emptyFs || !sdk.Cursor.models?.list) throw disconnected()
  return sdk
}

async function bounded<T>(work: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted()
  const stopped = Promise.withResolvers<never>()
  const abort = () => stopped.reject(disconnected())
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([work, stopped.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

type Session = {
  sdk: CursorSdk
  mode: CursorBilling
  apiKey: string
  expires: number
  fingerprint: string
  stop: AbortController
}
const endpointsChanged = () => !!(process.env.CURSOR_BACKEND_URL || process.env.CURSOR_WEBSITE_URL)
async function identify(sdk: CursorSdk, mode: CursorBilling, apiKey: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!apiKey.trim() || endpointsChanged()) throw disconnected()
  const { userId, userEmail } = account.parse(await bounded(sdk.Cursor.me({ apiKey }), signal))
  if (!userId && !userEmail) throw disconnected()
  return digest(['appraise.grok-sdk/v1', mode, userId ?? userEmail])
}

export function createCursorConnection(load = loadCursorSdk) {
  let active: Session | undefined
  let login: ReturnType<typeof createNativeSignIn> | undefined
  let failure: CursorConnectionStatus | undefined
  const catalog = createNativeModelCatalog()
  const sessions = createCursorSessions()

  function current() {
    if (
      !active ||
      endpointsChanged() ||
      active.expires <= Date.now() ||
      (active.mode === 'api-key' && process.env.CURSOR_API_KEY?.trim() !== active.apiKey)
    )
      return
    return active
  }
  // Browser login used store:null. Never log out the independent SDK/CLI profile.
  async function signOut(): Promise<CursorConnectionStatus> {
    login?.cancel()
    login = undefined
    active?.stop.abort()
    active = undefined
    failure = undefined
    catalog.clear()
    await sessions.clear()
    return { state: 'disconnected' }
  }
  async function status(): Promise<CursorConnectionStatus> {
    if (login) return login.progress()
    if (active && !current()) return signOut()
    if (active)
      return {
        state: 'connected',
        mode: active.mode,
        message:
          active.mode === 'browser'
            ? 'Connected through browser sign-in. Usage is billed to your Grok Build plan.'
            : 'Connected with CURSOR_API_KEY. Usage is billed to the key owner’s plan.',
      }
    if (failure) return failure
    if (endpointsChanged() || !(await load().catch(() => undefined))) return unavailable
    if (login || active || failure) return status()
    return { state: 'disconnected' }
  }
  async function signIn(mode: CursorBilling): Promise<CursorConnectionStatus> {
    if (login || active) return status()
    if (mode !== 'browser' && mode !== 'api-key') throw disconnected()
    const attempt = createNativeSignIn()
    login = attempt
    failure = undefined
    const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(180_000)])
    async function finish() {
      try {
        const sdk = await load()
        signal.throwIfAborted()
        if (endpointsChanged()) throw disconnected()
        const result =
          mode === 'browser'
            ? await bounded(
                sdk.Cursor.auth.login({
                  store: null,
                  openBrowser: true,
                  onLoginUrl: attempt.launch,
                  signal,
                  apiKeyName: 'AppraiseJS',
                }),
                signal,
              )
            : { apiKey: process.env.CURSOR_API_KEY?.trim() ?? '', apiKeyExpiresAtMs: Infinity }
        const { apiKey, apiKeyExpiresAtMs: expires } = result
        if (!(expires > Date.now())) throw disconnected()
        const fingerprint = await identify(sdk, mode, apiKey, signal)
        signal.throwIfAborted()
        if (login === attempt) active = { sdk, mode, apiKey, expires, fingerprint, stop: new AbortController() }
      } catch {
        if (login === attempt)
          failure = {
            state: 'failed',
            message:
              mode === 'browser'
                ? 'Grok Build sign-in failed. Use a local desktop browser and an eligible Grok Build plan.'
                : 'Could not verify CURSOR_API_KEY. Set your own Grok Build user key on the Appraise host and restart.',
          }
      } finally {
        if (login === attempt) login = undefined
      }
    }
    if (mode === 'api-key') {
      await finish()
      return status()
    }
    void finish()
    return attempt.progress()
  }

  async function verify(bound: Session, signal: AbortSignal) {
    if (current() !== bound) throw disconnected()
    const fingerprint = await identify(bound.sdk, bound.mode, bound.apiKey, signal).catch(() => undefined)
    if (!fingerprint || fingerprint !== bound.fingerprint || current() !== bound) throw disconnected()
  }
  async function models(bound: Session) {
    if (current() !== bound) throw disconnected()
    return catalog.read(bound.fingerprint, cursorSdkVersion, async () => {
      const signal = AbortSignal.any([bound.stop.signal, AbortSignal.timeout(30_000)])
      const items = await bounded(bound.sdk.Cursor.models.list({ apiKey: bound.apiKey }), signal).catch(() => {
        throw disconnected()
      })
      if (current() !== bound) throw disconnected()
      return managedWorkerModelOptions(
        'CURSOR',
        items.map(item => ({ value: item.id, label: item.displayName })),
      )
    })
  }
  async function modelOptions() {
    const bound = current()
    if (bound) return models(bound)
  }
  async function bindJourney(
    chat?: { project: string; model: string; secondaryModel?: string },
    role?: string,
    journey?: JourneyRuntimeScope,
  ) {
    const bound = current()
    if (!bound) throw disconnected()
    const identity = {
      protocol: 'cursor-sdk/v1' as const,
      sdkVersion: cursorSdkVersion,
      accountFingerprint: bound.fingerprint,
      billingMode: bound.mode,
    }
    // Keep network calls out of the SQLite reservation. The transaction only
    // checks that this exact session still owns the verified binding.
    if (journey) {
      const choices = await models(bound)
      if (!choices?.length || (journey.model && !choices.some(item => item.value === journey.model)))
        throw disconnected()
      await verify(bound, AbortSignal.any([bound.stop.signal, AbortSignal.timeout(30_000)]))
    }
    let consumed = false
    let closed = false
    return {
      identity,
      async assertReady() {
        if (current() !== bound) throw disconnected()
      },
      cleanupVerified: () => closed,
      modelOptions: () => models(bound),
      async run(
        prompt: string,
        outputSchema?: object,
        preferences: ManagedWorkerPreferences = {},
        dispatchSignal?: AbortSignal,
        reportProgress?: ReportManagedProviderProgress,
        onChatText?: (text: string) => void,
        session?: { key: string; previousTurn?: string; turn: string; continuationPrompt?: string },
      ) {
        if (consumed) throw disconnected()
        consumed = true
        // No SDK agent exists during preflight, including an account change.
        closed = true
        if (current() !== bound) throw disconnected()
        const signal = AbortSignal.any([
          bound.stop.signal,
          AbortSignal.timeout(grokJourneyDeadlineMs(role)),
          ...(dispatchSignal ? [dispatchSignal] : []),
        ])
        signal.throwIfAborted()
        const selected = preferences.managedWorkerModel ?? undefined
        if (
          (journey && (journey.model !== selected || onChatText)) ||
          (chat && (chat.model !== selected || !onChatText))
        )
          throw disconnected()
        const choices = await bounded(models(bound), signal)
        const model = selected ?? choices?.[0]?.value
        if (!model || !choices?.some(item => item.value === model)) throw disconnected()
        markChat('verifyStart')
        reportProgress?.('VERIFYING_ACCOUNT')
        await verify(bound, signal)
        markChat('verified')
        const sessionKey =
          session && (chat || journey)
            ? digest([identity, chat, journey && journeyRuntimeKey(journey), role, model, session.key])
            : undefined
        closed = false
        const answer = await sessions.execute(
          bound.sdk,
          bound.apiKey,
          { prompt, outputSchema, model, reportProgress, onChatText, ...session, sessionKey },
          signal,
          () => {
            closed = true
          },
        )
        signal.throwIfAborted()
        if (bound !== current()) throw disconnected()
        return answer
      },
    }
  }
  async function bindLookup() {
    const sender = await bindJourney()
    return async (signal: AbortSignal) => {
      const answer = await sender.run(
        'Return exactly {"action":"workspace_record_search"} for an Appraise project lookup.',
        undefined,
        {},
        signal,
      )
      return (
        answer.length <= 4096 &&
        z
          .object({ action: z.literal('workspace_record_search') })
          .strict()
          .safeParse(JSON.parse(answer)).success
      )
    }
  }
  return {
    status,
    signOut,
    signIn,
    bindLookup,
    bindJourney,
    modelOptions,
    fingerprint: () => current()?.fingerprint,
    cancel: (id: string) => (login?.id === id ? signOut() : status()),
  }
}

const state = globalThis as typeof globalThis & {
  appraiseGrokSdkConnection?: ReturnType<typeof createCursorConnection>
}
const connection = (state.appraiseGrokSdkConnection ??= createCursorConnection())
export const getCursorConnection = connection.status
export const cancelCursorSignIn = connection.cancel
export const startCursorSignIn = connection.signIn
export const disconnectCursor = connection.signOut
export const bindCursorLookup = connection.bindLookup
export const getCursorModelOptions = connection.modelOptions
export const bindCursorJourney = connection.bindJourney
export const cursorAccountFingerprint = connection.fingerprint
export async function prepareCursorChatModels(project: string, model: string, secondary?: string) {
  if (!project || !model) return false
  const options = await getCursorModelOptions()
  return [model, secondary].every(id => !id || options?.some(item => item.value === id))
}
