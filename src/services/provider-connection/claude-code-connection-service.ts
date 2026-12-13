import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { createHash } from 'node:crypto'
import { z } from 'zod'

import { ServiceError } from '@/services/shared/errors'
import {
  managedWorkerModelOptions,
  type ManagedWorkerPreferences,
} from '@/lib/quality-journey/managed-worker-preferences'

import {
  type ClaudeCodeCli,
  type ClaudeCodePreparedChat,
  ClaudeCodeLegacyCredentialError,
  type ClaudeCodeReply,
  resolveClaudeCodeCli,
} from './claude-code-cli'
import { markChat } from '@/services/conversation/chat-reply-progress'
import { createNativeModelCatalog } from './native-model-catalog'
import { bindVerifiedNativeLookup } from './native-lookup-binding'

export type ClaudeCodeConnectionStatus = {
  state: 'unavailable' | 'disconnected' | 'authorizing' | 'connected' | 'failed'
  message?: string
  requiresDisconnect?: true
}

const unavailable: ClaudeCodeConnectionStatus = {
  state: 'unavailable',
  message: 'Set up a verified Claude Code installation on the Appraise macOS host to connect.',
}

const authStatus = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  email: z.string().nullish(),
  orgId: z.string().optional(),
  apiProvider: z.string().optional(),
  subscriptionType: z.string().nullish(),
})

const subscriptionAuth = z.object({
  authMethod: z.literal('claude.ai'),
  apiProvider: z.literal('firstParty'),
  email: z.string().trim().min(1),
  subscriptionType: z.enum(['free', 'pro', 'max', 'ultra', 'team', 'enterprise']),
})

const modelListReply = z.object({
  type: z.literal('control_response'),
  response: z.object({
    subtype: z.literal('success'),
    request_id: z.literal('appraise-models'),
    response: z.object({ models: z.array(z.object({ value: z.string(), displayName: z.string() })).max(200) }),
  }),
})

const subscriptionRequired: ClaudeCodeConnectionStatus = {
  state: 'failed',
  message:
    'Claude Code could not verify an eligible Claude subscription. Connect your Claude subscription to continue.',
}

const legacyCredential: ClaudeCodeConnectionStatus = {
  state: 'failed',
  message: 'Clear the previous Claude Code sign-in, then reconnect to store credentials in Keychain.',
  requiresDisconnect: true,
}

function identifySubscription(auth: z.infer<typeof authStatus>) {
  const subscription = subscriptionAuth.safeParse(auth)
  if (!auth.loggedIn || !subscription.success) return undefined
  return JSON.stringify([subscription.data.email, auth.orgId, subscription.data.subscriptionType])
}

async function readSession(
  cli: ClaudeCodeCli,
  signal?: AbortSignal,
  preparedStatus?: (signal?: AbortSignal) => Promise<ClaudeCodeReply>,
) {
  const reply = await (preparedStatus ? preparedStatus(signal) : cli.run('status', { signal }))
  if (reply.exitCode !== 0 && reply.exitCode !== 1) throw new Error('Claude Code status unavailable.')
  const auth = authStatus.parse(JSON.parse(reply.output))
  if (auth.loggedIn !== (reply.exitCode === 0)) throw new Error('Claude Code returned inconsistent status.')
  return auth
}

async function observedSubscription(cli: ClaudeCodeCli): Promise<ClaudeCodeConnectionStatus> {
  try {
    const session = await readSession(cli)
    if (!session.loggedIn) return { state: 'disconnected' }
    return identifySubscription(session) ? { state: 'connected' } : subscriptionRequired
  } catch (error) {
    if (error instanceof ClaudeCodeLegacyCredentialError) return legacyCredential
    return { state: 'failed', message: 'Claude Code could not check your sign-in.' }
  }
}

export function createClaudeCodeConnection(resolveCli: () => Promise<ClaudeCodeCli | undefined>) {
  let operation: 'login' | 'logout' | undefined
  let failure: ClaudeCodeConnectionStatus | undefined
  let revision = 0
  let activeReads = 0
  const catalog = createNativeModelCatalog()

  async function status(): Promise<ClaudeCodeConnectionStatus> {
    if (operation) return { state: 'authorizing' }
    const startedAt = revision
    const cli = await resolveCli()
    if (startedAt !== revision) return status()
    if (!cli) return unavailable
    if (failure) return failure
    const observed = await observedSubscription(cli)
    if (startedAt !== revision) return status()
    return observed
  }

  async function changeSession(command: 'login' | 'logout'): Promise<ClaudeCodeConnectionStatus> {
    if (operation) return { state: 'authorizing' }
    if (activeReads > 0) return { state: 'connected', message: 'Wait for the current lookup to finish.' }
    operation = command
    revision += 1
    failure = undefined
    catalog.clear()
    releaseChat()

    const cli = await resolveCli()
    if (!cli) {
      operation = undefined
      return unavailable
    }

    const finish = async () => {
      try {
        const result = await cli.run(command)
        if (result.exitCode !== 0) throw new Error('Claude Code did not confirm the requested session change.')
        const session = await readSession(cli)
        if (session.loggedIn !== (command === 'login')) {
          throw new Error('Claude Code did not confirm the requested session change.')
        }
        if (session.loggedIn && !identifySubscription(session)) failure = subscriptionRequired
      } catch (error) {
        failure =
          error instanceof ClaudeCodeLegacyCredentialError
            ? legacyCredential
            : {
                state: 'failed',
                message:
                  command === 'login' ? 'Claude Code could not complete sign-in.' : 'Claude Code could not sign out.',
              }
      } finally {
        operation = undefined
      }
    }

    if (command === 'login') {
      void finish()
      return { state: 'authorizing' }
    }
    await finish()
    return failure ?? { state: 'disconnected' }
  }

  async function bindLookup() {
    const unavailableSession = () =>
      new ServiceError('Connect Claude Code in AI providers before sending a lookup.', 'CONFLICT')
    const boundRevision = revision
    return bindVerifiedNativeLookup<ClaudeCodeCli, ClaudeCodeReply, undefined>({
      resolveCli,
      identify: (cli, signal) => readSession(cli, signal).then(identifySubscription),
      current: () => !operation && boundRevision === revision,
      active: delta => {
        activeReads += delta
      },
      unavailable: unavailableSession,
      failed: undefined,
    })
  }

  let recent: { fingerprint: string; digest: string; revision: number; expires: number } | undefined
  let chatOpen = false
  let idleImage:
    | {
        cli: ClaudeCodeCli
        revision: number
        digest: string
        expires: number
        image: Promise<ClaudeCodePreparedChat | undefined>
        timer: ReturnType<typeof setTimeout>
      }
    | undefined
  let warming: Promise<void> | undefined
  let warmEpoch = 0
  function discardIdleImage() {
    const idle = idleImage
    idleImage = undefined
    if (!idle) return
    clearTimeout(idle.timer)
    void idle.image.then(image => image?.dispose()).catch(() => undefined)
  }
  function takeIdleImage(digest: string, boundRevision: number) {
    const idle = idleImage
    if (!idle || idle.digest !== digest || idle.revision !== boundRevision || idle.expires <= Date.now()) {
      if (idle) discardIdleImage()
      return
    }
    idleImage = undefined
    clearTimeout(idle.timer)
    return idle.image
  }
  function replenish(cli: ClaudeCodeCli) {
    const digest = cli.executableSha256
    if (!chatOpen || operation || failure || !cli.prepareChat || !digest) return
    if (
      idleImage &&
      idleImage.digest === digest &&
      idleImage.revision === revision &&
      idleImage.expires > Date.now() + 5_000
    )
      return
    discardIdleImage()
    const image = cli.prepareChat(true).catch(() => undefined)
    const timer = setTimeout(discardIdleImage, 60_000)
    timer.unref?.()
    idleImage = { cli, revision, digest, expires: Date.now() + 60_000, image, timer }
    void image.then(value => {
      if (!value && idleImage?.image === image) discardIdleImage()
    })
  }
  async function prepareChat() {
    chatOpen = true
    if (operation || failure || warming) return warming
    const startedAt = revision
    const startedEpoch = warmEpoch
    const task = (async () => {
      const cli = await resolveCli()
      if (!cli?.executableSha256 || operation || revision !== startedAt || warmEpoch !== startedEpoch) return
      replenish(cli)
      if (
        recent?.digest === cli.executableSha256 &&
        recent.revision === startedAt &&
        recent.expires > Date.now() + 60_000
      )
        return
      const subscription = await readSession(cli)
        .then(identifySubscription)
        .catch(() => undefined)
      if (operation || revision !== startedAt || warmEpoch !== startedEpoch) return
      if (!subscription) {
        recent = undefined
        catalog.clear()
        discardIdleImage()
        return
      }
      const next = fingerprint(subscription)
      if (recent && (recent.fingerprint !== next || recent.digest !== cli.executableSha256)) {
        catalog.clear()
        discardIdleImage()
      }
      recent = { fingerprint: next, digest: cli.executableSha256, revision, expires: Date.now() + 120_000 }
    })().catch(() => undefined)
    warming = task
    try {
      await task
    } finally {
      if (warming === task) warming = undefined
    }
  }
  function releaseChat() {
    chatOpen = false
    warmEpoch += 1
    warming = undefined
    recent = undefined
    discardIdleImage()
  }
  function fingerprint(subscription: string) {
    return createHash('sha256').update('appraise.claude-code.account.v1\0').update(subscription).digest('hex')
  }

  async function bindJourney(chat = false) {
    const unavailableSession = () =>
      new ServiceError('Connect Claude Code in AI providers before starting a Journey role.', 'CONFLICT')
    const boundRevision = revision
    const boundEpoch = warmEpoch
    if (operation) throw unavailableSession()
    // A verified standby is sufficient to bind the catalogue. The live
    // installation is still resolved independently at the dispatch boundary.
    const standby =
      chat &&
      idleImage &&
      idleImage.revision === boundRevision &&
      idleImage.expires > Date.now() + 5_000 &&
      recent?.digest === idleImage.digest &&
      recent.revision === boundRevision &&
      recent.expires > Date.now()
        ? idleImage
        : undefined
    const cli = standby?.cli ?? (await resolveCli())
    if (
      !cli?.executableSha256 ||
      !/^[a-f0-9]{64}$/.test(cli.executableSha256) ||
      operation ||
      revision !== boundRevision
    )
      throw unavailableSession()
    const idle = chat ? takeIdleImage(cli.executableSha256, boundRevision) : undefined
    const prepared = chat ? (idle ?? cli.prepareChat?.().catch(() => undefined)) : undefined
    if (chat) {
      markChat(idle ? 'standbyClaimed' : 'standbyMiss')
      void prepared?.then(image => image?.beginStatusVerification?.()).catch(() => undefined)
      replenish(cli)
    }
    // A recent Chat binding only identifies the catalogue. The final CLI
    // account check remains mandatory before every message.
    const warm =
      chat &&
      recent &&
      recent.digest === cli.executableSha256 &&
      recent.revision === revision &&
      recent.expires > Date.now()
        ? recent
        : undefined
    const account =
      warm?.fingerprint ??
      (await readSession(cli)
        .then(identifySubscription)
        .then(value => value && fingerprint(value))
        .catch(() => undefined))
    if (!account || operation || revision !== boundRevision) {
      await prepared?.then(image => image?.dispose())
      throw unavailableSession()
    }
    const identity = {
      executableSha256: cli.executableSha256,
      accountFingerprint: account,
      protocol: 'claude-code-print/v1' as const,
    }
    let consumed = false
    return {
      identity,
      async dispose() {
        if (consumed) return
        consumed = true
        await prepared?.then(image => image?.dispose())
      },
      modelOptions: () => readModels(cli, account, boundRevision),
      authorizationFailed() {
        if (operation || revision !== boundRevision) return
        catalog.clear()
        releaseChat()
        revision += 1
        failure = {
          state: 'failed',
          message:
            'Claude Code could not renew access. Check that your Mac keychain is unlocked, then connect Claude Code again.',
        }
      },
      async run(
        prompt: string,
        outputSchema?: object,
        preferences: ManagedWorkerPreferences = {},
        signal?: AbortSignal,
        reportProgress?: ReportManagedProviderProgress,
        onChatText?: (text: string) => void,
      ): Promise<ClaudeCodeReply> {
        signal?.throwIfAborted()
        if (consumed || operation || revision !== boundRevision) throw unavailableSession()
        consumed = true
        activeReads += 1
        try {
          markChat('verifyStart')
          // A Chat status check can use the already staged, digest-verified
          // image. Resolve and hash the current runtime in parallel; reject if
          // it differs before a prompt is written.
          const runtime = resolveCli()
            .then(value => {
              markChat('runtimeReady')
              return value
            })
            .catch(() => undefined)
          const [current, currentSubscription] = await Promise.all([
            runtime,
            (chat
              ? Promise.resolve(prepared).then(image =>
                  readSession(cli, signal, image?.status).then(identifySubscription),
                )
              : runtime.then(value =>
                  value?.executableSha256 === identity.executableSha256 && value
                    ? readSession(value, signal).then(identifySubscription)
                    : undefined,
                )
            ).catch(() => undefined),
          ])
          if (
            !current ||
            current.executableSha256 !== identity.executableSha256 ||
            !currentSubscription ||
            fingerprint(currentSubscription) !== account ||
            operation ||
            revision !== boundRevision
          ) {
            releaseChat()
            catalog.clear()
            throw unavailableSession()
          }
          markChat('verified')
          signal?.throwIfAborted()
          if (chat && boundEpoch === warmEpoch)
            recent = {
              fingerprint: account,
              digest: identity.executableSha256,
              revision,
              expires: Date.now() + 120_000,
            }
          const options = {
            input: prompt,
            journeySchema: outputSchema,
            ...(signal ? { signal } : {}),
            ...(reportProgress ? { reportJourneyProgress: reportProgress } : {}),
            ...(onChatText ? { onChatText } : {}),
            ...(preferences.managedWorkerModel ? { journeyModel: preferences.managedWorkerModel } : {}),
            ...(preferences.managedWorkerEffort ? { journeyEffort: preferences.managedWorkerEffort } : {}),
          }
          const image = await prepared
          signal?.throwIfAborted()
          return image ? await image.run(options) : await current.run('journey', options)
        } finally {
          activeReads -= 1
          await prepared?.then(image => image?.dispose())
        }
      },
    }
  }

  async function readModels(cli: ClaudeCodeCli, subscription: string, boundRevision: number) {
    if (!cli.executableSha256 || operation || revision !== boundRevision) return
    const digest = cli.executableSha256
    return catalog.read(subscription, digest, async () => {
      activeReads += 1
      try {
        const reply = await cli.run('models')
        if (reply.exitCode !== 0 || operation || revision !== boundRevision) return
        for (const line of reply.output.trim().split('\n')) {
          let packet: ReturnType<typeof modelListReply.safeParse>
          try {
            packet = modelListReply.safeParse(JSON.parse(line))
          } catch {
            continue
          }
          if (packet.success) {
            return managedWorkerModelOptions(
              'CLAUDE_CODE',
              packet.data.response.response.models.map(model => ({ value: model.value, label: model.displayName })),
            )
          }
        }
      } finally {
        activeReads -= 1
      }
    })
  }

  async function modelOptions() {
    if (operation) return
    const startedAt = revision
    const cli = await resolveCli()
    if (!cli) return
    const subscription = await readSession(cli)
      .then(identifySubscription)
      .catch(() => undefined)
    if (operation || revision !== startedAt) return
    if (!subscription || !cli.executableSha256) {
      recent = undefined
      return
    }
    const account = fingerprint(subscription)
    recent = { fingerprint: account, digest: cli.executableSha256, revision, expires: Date.now() + 120_000 }
    return readModels(cli, account, startedAt)
  }

  return {
    status,
    signIn: () => changeSession('login'),
    signOut: () => changeSession('logout'),
    bindLookup,
    bindJourney,
    modelOptions,
    prepareChat,
    releaseChat,
  }
}

const processState = globalThis as typeof globalThis & {
  appraiseClaudeCodeConnection?: ReturnType<typeof createClaudeCodeConnection>
}
const connection = (processState.appraiseClaudeCodeConnection ??= createClaudeCodeConnection(resolveClaudeCodeCli))

export const getClaudeCodeConnection = connection.status
export const startClaudeCodeSignIn = connection.signIn
export const disconnectClaudeCode = connection.signOut
export const bindClaudeCodeLookup = connection.bindLookup
export const bindClaudeCodeJourney = connection.bindJourney
export const getClaudeCodeModelOptions = connection.modelOptions
export const prepareClaudeCodeChat = connection.prepareChat
export const releaseClaudeCodeChat = connection.releaseChat
