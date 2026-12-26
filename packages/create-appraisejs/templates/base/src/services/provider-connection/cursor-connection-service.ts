import { createNativeSignIn, nativeSessionBusy } from './native-sign-in'
import { journeyRuntimeKey, type JourneyRuntimeScope } from './journey-runtime'
import { markChat } from '@/services/conversation/chat-reply-progress'
import { grokJourneyDeadlineMs, type ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { createHash } from 'node:crypto'
import { z } from 'zod'

import type { ManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import { ServiceError } from '@/services/shared/errors'

import { requestCursorJourney, requestCursorModelOptions } from './cursor-acp'
import { cursorCanConnectWithoutProfile, type CursorCli, resolveCursorCli } from './cursor-cli'
import { createCursorChatTransport, createCursorJourneyTransport } from './cursor-chat-transport'
import { createNativeModelCatalog } from './native-model-catalog'
import { bindVerifiedNativeLookup } from './native-lookup-binding'

function sessionFailure(command: 'login' | 'logout'): CursorConnectionStatus {
  return {
    state: 'failed',
    message:
      command === 'login'
        ? 'Grok Build could not complete sign-in. Make sure this computer can open its default browser, then try again.'
        : 'Grok Build could not sign out.',
  }
}

export type CursorConnectionStatus = {
  state: 'unavailable' | 'disconnected' | 'authorizing' | 'connected' | 'failed'
  preparing?: true
  attemptId?: string
  message?: string
}

const unavailable: CursorConnectionStatus =
  process.platform === 'win32'
    ? {
        state: 'unavailable',
        message: 'Grok Build’s verified CLI could not be prepared on this computer. Check the internet connection.',
      }
    : {
        state: 'unavailable',
        message: 'Set up a verified Grok Build CLI bundle on the Appraise macOS host to connect.',
      }

const accountStatus = z.object({
  status: z.enum(['authenticated', 'partially-authenticated', 'unauthenticated']),
  isAuthenticated: z.boolean(),
  hasAccessToken: z.boolean(),
  hasRefreshToken: z.boolean(),
  userInfo: z
    .object({
      userId: z.union([z.string().trim().min(1), z.number().int().positive().safe()]).nullish(),
      email: z.string().email().nullish(),
    })
    .nullish(),
})

function verifiedAccount(status: z.infer<typeof accountStatus>) {
  if (status.status !== 'authenticated') return undefined
  const { userId, email } = status.userInfo ?? {}
  const authorized = [status.isAuthenticated, status.hasAccessToken, status.hasRefreshToken].every(Boolean)
  if (!authorized || (!userId && !email)) throw new Error('Grok Build did not verify a browser account.')
  return userId == null ? `email:${email}` : `user-id:${userId}`
}

async function readAccount(cli: CursorCli, signal?: AbortSignal) {
  const reply = await cli.auth('status', signal)
  if (reply.exitCode !== 0) throw new Error('Grok Build account status unavailable.')
  return verifiedAccount(accountStatus.parse(JSON.parse(reply.output)))
}

async function observedAccount(cli: CursorCli): Promise<'connected' | 'disconnected' | 'failed'> {
  try {
    return (await readAccount(cli)) ? 'connected' : 'disconnected'
  } catch {
    return 'failed'
  }
}

function observedStatus(observed: 'disconnected' | 'failed'): CursorConnectionStatus {
  if (observed === 'disconnected') return { state: 'disconnected' }
  return { state: 'failed', message: 'Grok Build could not check your sign-in.' }
}

export function createCursorConnection(
  resolveCli: () => Promise<CursorCli | undefined>,
  canConnectWithoutProfile: () => Promise<boolean> = async () => false,
) {
  let operation: 'login' | 'logout' | undefined
  let login: ReturnType<typeof createNativeSignIn> | undefined
  function progress(): CursorConnectionStatus {
    return login?.progress() ?? { state: 'authorizing' }
  }

  async function cancel(attemptId: string): Promise<CursorConnectionStatus> {
    if (!login || login.id !== attemptId) return status()
    login.cancel()
    login = undefined
    operation = undefined
    revision++
    failure = undefined
    return { state: 'disconnected', message: 'Sign-in cancelled. You can close the provider tab or try again.' }
  }

  let failure: CursorConnectionStatus | undefined
  let revision = 0
  let activeReads = 0
  const catalog = createNativeModelCatalog()
  const chatTransport = createCursorChatTransport()
  let journeyTransport: ReturnType<typeof createCursorJourneyTransport> | undefined
  let lastChat: { scope: string; key: string; account: string } | undefined
  let discoveryAccount: string | undefined
  let rotation: AbortController | undefined
  async function retireChat() {
    rotation?.abort()
    discoveryAccount = undefined
    lastChat = undefined
    await chatTransport.clear()
  }

  async function status(): Promise<CursorConnectionStatus> {
    if (operation) return progress()
    const startedAt = revision
    if (await canConnectWithoutProfile()) {
      return startedAt === revision ? (failure ?? { state: 'disconnected' }) : status()
    }
    const cli = await resolveCli()
    if (startedAt !== revision) return status()
    if (!cli) return unavailable
    const observed = await observedAccount(cli)
    if (observed !== 'connected') {
      catalog.clear()
      await journeyTransport?.clear()
      await retireChat()
    }
    if (startedAt !== revision) return status()
    if (observed === 'connected') {
      failure = undefined
      return { state: 'connected' }
    }
    return failure ?? observedStatus(observed)
  }

  async function changeSession(command: 'login' | 'logout'): Promise<CursorConnectionStatus> {
    const busy = nativeSessionBusy(operation, activeReads, progress)
    if (busy) return busy
    operation = command
    failure = undefined
    const attempt = command === 'login' ? createNativeSignIn() : undefined
    login = attempt
    revision += 1
    catalog.clear()
    await journeyTransport?.clear()
    await retireChat()

    async function finish(cli: CursorCli) {
      try {
        const result = await cli.auth(command, attempt?.signal, attempt?.launch)
        if (attempt?.signal.aborted) return
        login = undefined
        if (result.exitCode !== 0 || Boolean(await readAccount(cli)) !== (command === 'login')) {
          throw new Error('Grok Build did not confirm the requested session change.')
        }
      } catch {
        if (attempt?.signal.aborted) return
        failure = sessionFailure(command)
      } finally {
        if (!attempt?.signal.aborted) {
          login = undefined
          operation = undefined
        }
      }
    }

    if (command === 'login' && (await canConnectWithoutProfile())) {
      void resolveCli()
        .catch(() => undefined)
        .then(cli => {
          if (attempt?.signal.aborted) return
          if (cli) return finish(cli)
          login = undefined
          failure = { state: 'failed', message: 'Grok Build’s verified CLI could not be prepared. Try again.' }
          operation = undefined
        })
      return progress()
    }
    const cli = await resolveCli()
    if (attempt?.signal.aborted) return status()
    if (!cli) {
      login = undefined
      operation = undefined
      return unavailable
    }
    if (command === 'login') {
      void finish(cli)
      return progress()
    }
    await finish(cli)
    return failure ?? { state: 'disconnected' }
  }

  async function bindRead<Result, Failed>(failed: Failed) {
    const disconnected = () =>
      new ServiceError('Connect Grok Build in AI providers before sending a lookup.', 'CONFLICT')
    const boundRevision = revision
    return bindVerifiedNativeLookup<CursorCli, Result, Failed>({
      resolveCli,
      identify: readAccount,
      current: () => !operation && boundRevision === revision,
      active: delta => {
        activeReads += delta
      },
      unavailable: disconnected,
      failed,
    })
  }

  function discoveryKey(digest: string, account: string, epoch: number) {
    return JSON.stringify(['catalog', digest, createHash('sha256').update(account).digest('hex'), epoch])
  }

  async function readVerifiedModels(cli: CursorCli, account: string, startedAt: number) {
    const digest = cli.bundleSha256
    if (operation || startedAt !== revision) return
    return catalog.read(account, digest, async background => {
      const signal = AbortSignal.timeout(30_000)
      activeReads += 1
      try {
        const options =
          !background && digest
            ? await chatTransport.discover(cli, discoveryKey(digest, account, startedAt), signal)
            : await cli.lookup((child, cwd) => requestCursorModelOptions(child, cwd, signal), signal)
        if (operation || startedAt !== revision) return

        return options
      } finally {
        activeReads -= 1
      }
    })
  }

  async function modelOptions() {
    if (operation) return
    const startedAt = revision
    const cli = await resolveCli()
    if (!cli || operation || startedAt !== revision) return
    activeReads += 1
    try {
      const account = await readAccount(cli)
      if (!account || operation || startedAt !== revision) {
        catalog.clear()
        return
      }
      const models = await readVerifiedModels(cli, account, startedAt)
      if (
        models?.length &&
        cli.bundleSha256 &&
        chatTransport.reusable(discoveryKey(cli.bundleSha256, account, startedAt))
      )
        discoveryAccount = account
      return models
    } finally {
      activeReads -= 1
    }
  }

  async function prepareChatModels(project: string, model: string, secondaryModel?: string) {
    if (operation || !project || !model) return false
    const epoch = revision
    const cli = await resolveCli()
    if (!cli?.bundleSha256 || operation || revision !== epoch) return false
    const controller = new AbortController()
    // The catalogue and first model session may each need a cold handshake.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(70_000)])
    activeReads += 1
    try {
      const account = await readAccount(cli, signal)
      if (!account || operation || revision !== epoch) return false
      const models = [...new Set([model, secondaryModel].filter((value): value is string => !!value))].sort()
      const scope = JSON.stringify([project, models, cli.bundleSha256, epoch])
      const key = JSON.stringify([
        scope,
        createHash('sha256').update('appraise.cursor.account.v1\0').update(account).digest('hex'),
      ])
      const catalogKey = discoveryKey(cli.bundleSha256, account, epoch)
      if (!chatTransport.canPrewarm(key, catalogKey)) return false
      const available = await readVerifiedModels(cli, account, epoch)
      if (!available || models.some(value => !available.some(option => option.value === value))) return false
      if (operation || revision !== epoch || signal.aborted) return false
      const ready = await chatTransport.prewarm(
        cli,
        key,
        catalogKey,
        [model, ...models.filter(value => value !== model)],
        signal,
      )
      if (ready && !operation && revision === epoch) lastChat = { scope, key, account }
      return ready
    } catch {
      return false
    } finally {
      controller.abort()
      activeReads -= 1
    }
  }

  async function presence(tab: string, event: 'open' | 'close' | 'resume') {
    const epoch = revision
    const replace = await chatTransport.presence(tab, event)
    if (!replace || operation || epoch !== revision || rotation || activeReads) return

    // Only replace a previously warmed process. Never send a keepalive prompt
    // or let an old sign-in repopulate the idle slot after logout.
    lastChat = undefined
    const controller = new AbortController()
    rotation = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
    try {
      const cli = await resolveCli()
      if (!cli?.bundleSha256 || signal.aborted) return
      const account = await readAccount(cli, signal)
      if (!account || signal.aborted || operation || epoch !== revision || activeReads) return
      const key = discoveryKey(cli.bundleSha256, account, epoch)
      await chatTransport.discover(cli, key, signal)
      if (!signal.aborted && chatTransport.reusable(key)) discoveryAccount = account
    } catch {
      // A failed warm-up leaves the next user send on the ordinary cold path.
    } finally {
      rotation = undefined
    }
  }

  async function bindJourney(
    chat?: { project: string; model: string; secondaryModel?: string },
    role?: string,
    journey?: JourneyRuntimeScope,
  ) {
    const disconnected = () =>
      new ServiceError('Connect Grok Build in AI providers before starting a Journey role.', 'CONFLICT')
    const boundRevision = revision
    if (operation) throw disconnected()
    const cli = await resolveCli()
    if (!cli?.bundleSha256 || !/^[a-f0-9]{64}$/.test(cli.bundleSha256)) throw disconnected()
    const models =
      chat && [...new Set([chat.model, chat.secondaryModel].filter((value): value is string => !!value))].sort()
    const scope = chat && JSON.stringify([chat.project, models, cli.bundleSha256, boundRevision])
    // A warm binding may reuse catalogue identity, but run() still verifies
    // the live account and runtime before any prompt leaves the app.
    const warm = scope && lastChat?.scope === scope && chatTransport.reusable(lastChat.key) ? lastChat : undefined
    const discovered =
      scope &&
      discoveryAccount &&
      chatTransport.reusable(discoveryKey(cli.bundleSha256, discoveryAccount, boundRevision))
        ? discoveryAccount
        : undefined
    const journeyScope =
      !chat && journey ? JSON.stringify([journeyRuntimeKey(journey), cli.bundleSha256, boundRevision]) : undefined
    const runtime = journeyScope ? (journeyTransport ??= createCursorJourneyTransport()) : undefined
    const epoch = runtime?.epoch
    const cached = journeyScope ? runtime?.lease(journeyScope) : undefined
    const fingerprint = (value: string) =>
      createHash('sha256').update('appraise.cursor.account.v1\0').update(value).digest('hex')
    // Check an idle process against the live account before claiming work. A
    // changed account must never consume an assignment or inherit that process.
    const account = warm?.account ?? discovered ?? (await readAccount(cli).catch(() => undefined))
    if (
      !account ||
      (cached && fingerprint(account) !== cached.fingerprint) ||
      operation ||
      revision !== boundRevision ||
      epoch?.aborted
    ) {
      if (chat) await retireChat()
      await runtime?.clear()
      throw disconnected()
    }
    const identity = {
      bundleSha256: cli.bundleSha256,
      accountFingerprint: fingerprint(account),
      protocol: 'cursor-acp/v1' as const,
    }
    // Opening a first session takes many round trips. Start it beside the live account check. It
    // carries no prompt, and a failed check retires it before anything is sent.
    function startChatTransport(dispatchSignal?: AbortSignal) {
      if (!cli?.bundleSha256 || !account || !chat || !scope) return
      const key = JSON.stringify([scope, identity.accountFingerprint])
      const catalogKey = discoveryKey(cli.bundleSha256, account, boundRevision)
      if (chatTransport.reusable(key) || chatTransport.reusable(catalogKey)) return
      const deadline = AbortSignal.timeout(70_000)
      const signal = dispatchSignal ? AbortSignal.any([dispatchSignal, deadline]) : deadline
      void chatTransport.prewarm(cli, key, catalogKey, [chat.model], signal).catch(() => false)
    }
    let consumed = false
    let closed = false
    return {
      identity,
      cleanupVerified: () => closed,
      async modelOptions() {
        if (operation || revision !== boundRevision) throw disconnected()
        const options = await readVerifiedModels(cli, account, boundRevision)
        if (!options) throw disconnected()
        return options
      },
      async run(
        prompt: string,
        outputSchema?: object,
        preferences: ManagedWorkerPreferences = {},
        dispatchSignal?: AbortSignal,
        reportProgress?: ReportManagedProviderProgress,
        onChatText?: (text: string) => void,
        session?: { key: string; previousTurn?: string; turn: string; continuationPrompt?: string },
      ) {
        dispatchSignal?.throwIfAborted()
        if (consumed || operation || revision !== boundRevision) throw disconnected()
        consumed = true
        activeReads += 1
        try {
          markChat('verifyStart')
          if (onChatText) startChatTransport(dispatchSignal)
          // The bound CLI owns a verified, leased bundle. Verify its account
          // while resolving the current bundle, then require both identities.
          const currentRuntime = resolveCli()
            .then(value => {
              markChat('runtimeReady')
              return value
            })
            .catch(() => undefined)
          // Resolve the bundle before deciding whether this exact lease is
          // still available. There is no await between a warm match and take().
          const chatAccount = chat ? readAccount(cli, dispatchSignal).catch(() => undefined) : undefined
          const current = await currentRuntime
          const retained = cached && journeyScope && runtime?.lease(journeyScope) === cached
          let currentAccount: string | undefined
          if (retained) currentAccount = account
          else if (chatAccount) currentAccount = await chatAccount
          else if (current && current.bundleSha256 === identity.bundleSha256) {
            if (journeyScope) reportProgress?.('VERIFYING_ACCOUNT')
            currentAccount = await readAccount(current, dispatchSignal).catch(() => undefined)
          }
          if (
            !current ||
            current.bundleSha256 !== identity.bundleSha256 ||
            !currentAccount ||
            currentAccount !== account ||
            epoch?.aborted ||
            operation ||
            revision !== boundRevision
          ) {
            if (chat) await retireChat()
            await runtime?.clear()
            throw disconnected()
          }
          markChat('verified')
          const deadline = AbortSignal.timeout(grokJourneyDeadlineMs(chat ? undefined : role))
          const signal = dispatchSignal ? AbortSignal.any([dispatchSignal, deadline]) : deadline
          signal.throwIfAborted()
          // A session is narrower than its transport. Never forward local keys or turn IDs
          // to the provider, or allow them to substitute for live identity checks.
          const continuity = session && {
            sessionKey: createHash('sha256')
              .update(
                JSON.stringify([
                  chat ? 'chat' : 'journey',
                  scope ?? journeyScope,
                  role,
                  identity.accountFingerprint,
                  session.key,
                ]),
              )
              .digest('hex'),
            previousTurn: session.previousTurn,
            turn: session.turn,
          }
          if (journeyScope && runtime) {
            if (preferences.managedWorkerModel !== journey?.model || onChatText) throw disconnected()
            return await runtime.send(
              current,
              journeyScope,
              identity.accountFingerprint,
              signal,
              { prompt, outputSchema, model: journey?.model, reportProgress, ...continuity },
              () => {
                closed = true
              },
              retained ? cached : undefined,
            )
          }
          if (
            chat &&
            scope &&
            onChatText &&
            !outputSchema &&
            !reportProgress &&
            preferences.managedWorkerModel === chat.model
          ) {
            const key = JSON.stringify([scope, identity.accountFingerprint])
            const answer = await chatTransport.send(
              current,
              key,
              signal,
              {
                prompt,
                model: chat.model,
                secondaryModel: chat.secondaryModel,
                onChatText,
                ...continuity,
                continuationPrompt: session?.continuationPrompt,
              },
              discoveryKey(identity.bundleSha256, account, boundRevision),
            )
            if (chatTransport.reusable(key)) lastChat = { scope, key, account }
            return answer
          }
          return await current.lookup(
            (child, cwd) => {
              child.once('close', () => {
                closed = true
              })
              return requestCursorJourney(child, cwd, signal, {
                prompt,
                outputSchema,
                model: preferences.managedWorkerModel ?? undefined,
                ...(reportProgress ? { reportProgress } : {}),
                ...(onChatText ? { onChatText } : {}),
              })
            },
            signal,
            { journey: true },
          )
        } finally {
          activeReads -= 1
        }
      },
    }
  }

  return {
    status,
    cancel,
    signIn: () => changeSession('login'),
    signOut: () => changeSession('logout'),
    bindLookup: () => bindRead<boolean, false>(false),
    modelOptions,
    prepareChatModels,
    bindJourney,
    presence,
  }
}

const processState = globalThis as typeof globalThis & {
  appraiseCursorConnection?: ReturnType<typeof createCursorConnection>
}
const connection = (processState.appraiseCursorConnection ??= createCursorConnection(
  resolveCursorCli,
  cursorCanConnectWithoutProfile,
))

export const updateCursorChatPresence = connection.presence
export const getCursorConnection = connection.status
export const cancelCursorSignIn = connection.cancel
export const startCursorSignIn = connection.signIn
export const disconnectCursor = connection.signOut
export const bindCursorLookup = connection.bindLookup
export const getCursorModelOptions = connection.modelOptions
export const bindCursorJourney = connection.bindJourney
export const prepareCursorChatModels = connection.prepareChatModels
