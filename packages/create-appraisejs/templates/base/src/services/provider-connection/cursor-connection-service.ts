import { markChat } from '@/services/conversation/chat-reply-progress'
import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { createHash } from 'node:crypto'
import { z } from 'zod'

import type { ManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import { ServiceError } from '@/services/shared/errors'

import { requestCursorJourney, requestCursorModelOptions } from './cursor-acp'
import { cursorCanConnectWithoutProfile, type CursorCli, resolveCursorCli } from './cursor-cli'
import { createNativeModelCatalog } from './native-model-catalog'
import { bindVerifiedNativeLookup } from './native-lookup-binding'

export type CursorConnectionStatus = {
  state: 'unavailable' | 'disconnected' | 'authorizing' | 'connected' | 'failed'
  message?: string
}

const unavailable: CursorConnectionStatus = {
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
  let failure: CursorConnectionStatus | undefined
  let revision = 0
  let activeReads = 0
  const catalog = createNativeModelCatalog()

  async function status(): Promise<CursorConnectionStatus> {
    if (operation) return { state: 'authorizing' }
    const startedAt = revision
    if (await canConnectWithoutProfile()) {
      return startedAt === revision ? (failure ?? { state: 'disconnected' }) : status()
    }
    const cli = await resolveCli()
    if (startedAt !== revision) return status()
    if (!cli) return unavailable
    const observed = await observedAccount(cli)
    if (observed !== 'connected') catalog.clear()
    if (startedAt !== revision) return status()
    if (observed === 'connected') {
      failure = undefined
      return { state: 'connected' }
    }
    return failure ?? observedStatus(observed)
  }

  async function changeSession(command: 'login' | 'logout'): Promise<CursorConnectionStatus> {
    if (operation) return { state: 'authorizing' }
    if (activeReads > 0) return { state: 'connected', message: 'Wait for the current lookup to finish.' }
    operation = command
    revision += 1
    failure = undefined
    catalog.clear()

    async function finish(cli: CursorCli) {
      try {
        const result = await cli.auth(command)
        if (result.exitCode !== 0 || Boolean(await readAccount(cli)) !== (command === 'login')) {
          throw new Error('Grok Build did not confirm the requested session change.')
        }
      } catch {
        failure = {
          state: 'failed',
          message:
            command === 'login'
              ? 'Grok Build could not complete sign-in. Make sure this Mac can open its default browser, then try again.'
              : 'Grok Build could not sign out.',
        }
      } finally {
        operation = undefined
      }
    }

    if (command === 'login' && (await canConnectWithoutProfile())) {
      void resolveCli()
        .catch(() => undefined)
        .then(cli => {
          if (cli) return finish(cli)
          failure = { state: 'failed', message: 'Grok Build’s verified CLI could not be prepared. Try again.' }
          operation = undefined
        })
      return { state: 'authorizing' }
    }
    const cli = await resolveCli()
    if (!cli) {
      operation = undefined
      return unavailable
    }
    if (command === 'login') {
      void finish(cli)
      return { state: 'authorizing' }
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

  async function readVerifiedModels(cli: CursorCli, account: string, startedAt: number) {
    const digest = cli.bundleSha256
    if (operation || startedAt !== revision) return
    return catalog.read(account, digest, async () => {
      const signal = AbortSignal.timeout(30_000)
      activeReads += 1
      try {
        const options = await cli.lookup((child, cwd) => requestCursorModelOptions(child, cwd, signal), signal)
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
      return await readVerifiedModels(cli, account, startedAt)
    } finally {
      activeReads -= 1
    }
  }

  async function bindJourney() {
    const disconnected = () =>
      new ServiceError('Connect Grok Build in AI providers before starting a Journey role.', 'CONFLICT')
    const boundRevision = revision
    if (operation) throw disconnected()
    const cli = await resolveCli()
    if (!cli?.bundleSha256 || !/^[a-f0-9]{64}$/.test(cli.bundleSha256)) throw disconnected()
    const account = await readAccount(cli).catch(() => undefined)
    if (!account || operation || revision !== boundRevision) throw disconnected()
    const identity = {
      bundleSha256: cli.bundleSha256,
      accountFingerprint: createHash('sha256').update('appraise.cursor.account.v1\0').update(account).digest('hex'),
      protocol: 'cursor-acp/v1' as const,
    }
    let consumed = false
    return {
      identity,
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
      ) {
        dispatchSignal?.throwIfAborted()
        if (consumed || operation || revision !== boundRevision) throw disconnected()
        consumed = true
        activeReads += 1
        try {
          const current = await resolveCli()
          if (!current || current.bundleSha256 !== identity.bundleSha256) throw disconnected()
          const currentAccount = await readAccount(current, dispatchSignal).catch(() => undefined)
          if (currentAccount !== account || operation || revision !== boundRevision) throw disconnected()
          markChat('verified')
          const deadline = AbortSignal.timeout(180_000)
          const signal = dispatchSignal ? AbortSignal.any([dispatchSignal, deadline]) : deadline
          signal.throwIfAborted()
          return await current.lookup(
            (child, cwd) =>
              requestCursorJourney(child, cwd, signal, {
                prompt,
                outputSchema,
                model: preferences.managedWorkerModel ?? undefined,
                ...(reportProgress ? { reportProgress } : {}),
                ...(onChatText ? { onChatText } : {}),
              }),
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
    signIn: () => changeSession('login'),
    signOut: () => changeSession('logout'),
    bindLookup: () => bindRead<boolean, false>(false),
    modelOptions,
    bindJourney,
  }
}

const processState = globalThis as typeof globalThis & {
  appraiseCursorConnection?: ReturnType<typeof createCursorConnection>
}
const connection = (processState.appraiseCursorConnection ??= createCursorConnection(
  resolveCursorCli,
  cursorCanConnectWithoutProfile,
))

export const getCursorConnection = connection.status
export const startCursorSignIn = connection.signIn
export const disconnectCursor = connection.signOut
export const bindCursorLookup = connection.bindLookup
export const getCursorModelOptions = connection.modelOptions
export const bindCursorJourney = connection.bindJourney
