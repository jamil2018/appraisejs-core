import { z } from 'zod'
import { createChatGptBackground, type ChatGptBackgroundChoices } from './chatgpt-background'
import { retireChatGptSessions } from './chatgpt-session'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir, platform } from 'node:os'
import path from 'node:path'

import {
  consumeChatGptSignInCallback,
  createChatGptSignInAttempt,
  type ChatGptSignInAttempt,
  type ChatGptSignInCallbackResult,
} from '@/lib/conversation/chatgpt-sign-in'

import { createChatGptCredentialStore } from './chatgpt-credential-store'
import { chatGptConnectionStatus, validateChatGptTokenResponse, type ChatGptCredentials } from './chatgpt-identity'

const CALLBACK_LIFETIME = 5 * 60_000
const JWKS_URL = 'https://auth.openai.com/.well-known/jwks.json'
const MAX_RESPONSE_BYTES = 96 * 1024
const ISSUED_CLIENT_ID = /^oaiapp_[A-Za-z0-9_-]{1,240}$/

type AccountStatus = ReturnType<typeof chatGptConnectionStatus>
export type ChatGptSettingsStatus = {
  grantId?: string
  account?: string
  background?: ChatGptBackgroundChoices & { revision: string }
} & (
  | AccountStatus
  | { state: 'awaiting-consent'; authorizationUrl: string; attemptId: string }
  | {
      state:
        | 'disconnecting'
        | 'disconnect-failed'
        | 'revocation-unconfirmed'
        | 'starting'
        | 'verifying'
        | 'denied'
        | 'timed-out'
        | 'failed'
        | 'storage-unavailable'
        | 'unavailable'
        | 'review-mode'
    }
)

export type ChatGptProfile = { key: string; label: string; selected: boolean }

type Registration = Awaited<ReturnType<ReturnType<typeof createChatGptCredentialStore>['listRegistrations']>>[number]

function registrationKey({ clientId, subject }: Registration) {
  return createHash('sha256')
    .update(JSON.stringify([clientId, subject]))
    .digest('hex')
}

type Pending = {
  choices?: ChatGptBackgroundChoices
  id: string
  attempt: ChatGptSignInAttempt
  subject?: string
  close: () => void
}

class InvalidAuthorizationGrant extends Error {}

function sendCallbackResponse(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(message)
}

function checkCallback(request: IncomingMessage, attempt: ChatGptSignInAttempt) {
  const expected = new URL(attempt.redirectUri)
  if (
    request.method !== 'GET' ||
    request.headers.host !== expected.host ||
    request.socket.remoteAddress !== '127.0.0.1' ||
    !request.url?.startsWith('/auth/callback?')
  ) {
    throw new Error('Invalid loopback request.')
  }
  return consumeChatGptSignInCallback(attempt, new URL(request.url, expected.origin).href)
}

async function providerJson(request: Promise<Response>, exchange = false): Promise<unknown> {
  const response = await request
  if (!response.body) throw new Error('ChatGPT authorization request failed.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) throw new Error('ChatGPT authorization response exceeded the limit.')
      chunks.push(value)
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (response.ok) return value
    if (exchange && response.status === 400 && invalidGrant(value)) throw new InvalidAuthorizationGrant()
    throw new Error('ChatGPT authorization request failed.')
  } finally {
    await reader.cancel()
  }
}

function invalidGrant(value: unknown) {
  return !!value && typeof value === 'object' && 'error' in value && value.error === 'invalid_grant'
}

async function discoverRevocationEndpoint(issuer: string, fetchProvider: typeof fetch, init: RequestInit) {
  const response = await fetchProvider(issuer + '/.well-known/openid-configuration', init)
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status >= 500) throw new Error('Temporary discovery failure')
    return
  }
  const metadata = await providerJson(Promise.resolve(response))
  const parsed = z.object({ issuer: z.literal(issuer), revocation_endpoint: z.url() }).safeParse(metadata)
  if (!parsed.success) return
  const url = new URL(parsed.data.revocation_endpoint)
  if (url.origin !== issuer || url.username || url.password || url.hash || url.search) return
  return url.href
}

async function revocationResult(response: Response) {
  if (response.status !== 200) {
    await response.body?.cancel()
    return response.status >= 500 ? undefined : false
  }
  const reader = response.body?.getReader()
  if (!reader) return true
  try {
    return Boolean((await reader.read()).done)
  } finally {
    await reader.cancel()
  }
}

// Keep provider bodies, URLs and errors out of settings, logs and action responses.
async function revokeSession(record: ChatGptCredentials, fetchProvider: typeof fetch): Promise<boolean> {
  if (!ISSUED_CLIENT_ID.test(record.client_id) || !record.refresh_token) return false
  let endpoint: string | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 250))
    const init = { redirect: 'error' as const, signal: AbortSignal.timeout(4000), cache: 'no-store' as const }
    try {
      if (!endpoint) {
        endpoint = await discoverRevocationEndpoint(record.issuer, fetchProvider, init)
        if (!endpoint) return false
      }
      const response = await fetchProvider(endpoint, {
        ...init,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token: record.refresh_token,
          token_type_hint: 'refresh_token',
          client_id: record.client_id,
        }).toString(),
      })
      const result = await revocationResult(response)
      if (result !== undefined) return result
    } catch {
      // Retry transient discovery or revocation failures while the record is still in custody.
    }
  }
  return false
}

export function createChatGptConnection(
  store: ReturnType<typeof createChatGptCredentialStore>,
  fetchProvider: typeof fetch = fetch,
) {
  const background = createChatGptBackground()
  let generation = 0
  let blockedGrant: string | undefined
  let revocationUnconfirmed = false
  let pending: Pending | undefined
  let operation: 'starting' | 'verifying' | 'disconnecting' | undefined
  let outcome: 'denied' | 'timed-out' | 'failed' | 'storage-unavailable' | undefined
  let retryClient: { clientId: string; until: number } | undefined

  async function profiles(): Promise<ChatGptProfile[]> {
    try {
      const [registrations, selected] = await Promise.all([store.listRegistrations(), store.readSelected()])
      return registrations.map(registration => {
        const key = registrationKey(registration)
        return {
          key,
          label: `${registration.email ?? 'Saved account'} · ${key.slice(0, 10).toUpperCase()}`,
          selected: registration.clientId === selected?.client_id && registration.subject === selected.subject,
        }
      })
    } catch {
      return []
    }
  }

  function selectedStatus({
    record,
    grantId,
    disconnecting,
  }: NonNullable<Awaited<ReturnType<typeof store.readSelection>>>): ChatGptSettingsStatus {
    const account = chatGptConnectionStatus(record)
    const state = disconnecting || blockedGrant === grantId ? 'disconnect-failed' : (outcome ?? account.state)
    return {
      ...account,
      state,
      grantId,
      ...(account.state === 'connected' &&
        state !== 'disconnect-failed' && { background: background.settings(grantId) }),
    }
  }

  async function status(): Promise<ChatGptSettingsStatus> {
    if (operation) return { state: operation }
    if (pending)
      return { state: 'awaiting-consent', authorizationUrl: pending.attempt.authorizationUrl, attemptId: pending.id }
    try {
      const selected = await store.readSelection()
      if (!selected) return { state: revocationUnconfirmed ? 'revocation-unconfirmed' : (outcome ?? 'disconnected') }
      return selectedStatus(selected)
    } catch {
      if (blockedGrant) return { state: 'disconnect-failed', grantId: blockedGrant }
      return { state: outcome ?? 'unavailable' }
    }
  }

  const busy = () => Boolean(operation || pending)

  async function lookupCredentials() {
    if (busy()) return undefined
    const revision = generation
    const selected = await store.readSelection()
    if (!selected || selected.disconnecting || blockedGrant === selected.grantId || busy() || revision !== generation)
      return undefined
    return chatGptConnectionStatus(selected.record).state === 'connected' ? selected : undefined
  }

  async function exchange(
    { attempt, subject }: Pending,
    callback: Extract<ChatGptSignInCallbackResult, { status: 'authorized' }>,
  ) {
    const init = { redirect: 'error' as const, signal: AbortSignal.timeout(15_000) }
    const { url, ...request } = callback.exchange
    const tokenResponse = await providerJson(fetchProvider(url, { ...request, ...init }), true)
    const jwks = await providerJson(fetchProvider(JWKS_URL, init))
    return validateChatGptTokenResponse(tokenResponse, {
      clientId: callback.clientId,
      hostId: attempt.client.hostId,
      nonce: attempt.nonce,
      expectedSubject: subject,
      jwks,
    })
  }

  async function handleCallback(request: IncomingMessage, response: ServerResponse, listener: Pending) {
    let callback: ChatGptSignInCallbackResult
    try {
      if (pending !== listener) throw new Error('ChatGPT sign-in attempt has expired.')
      callback = checkCallback(request, listener.attempt)
      if (callback.status === 'authorized' && !ISSUED_CLIENT_ID.test(callback.clientId)) {
        throw new Error('Invalid ChatGPT client registration.')
      }
    } catch {
      sendCallbackResponse(response, 400, 'This callback does not match an active Appraise sign-in.')
      return
    }
    pending = undefined
    listener.close()
    if (callback.status !== 'authorized') {
      outcome = callback.status === 'denied' ? 'denied' : 'failed'
      sendCallbackResponse(
        response,
        200,
        'Sign-in did not finish. Return to Appraise Integrations → AI providers to try again.',
      )
      return
    }
    operation = 'verifying'
    sendCallbackResponse(
      response,
      200,
      'AppraiseJS is still finishing ChatGPT sign-in. Return to Integrations → AI providers in AppraiseJS to see the result.',
    )
    try {
      const record = await exchange(listener, callback)
      retryClient = undefined
      try {
        const grantId = await store.write(record)
        if (listener.choices && chatGptConnectionStatus(record).state === 'connected') {
          const key = registrationKey({ clientId: record.client_id, subject: record.subject })
          background.update(grantId, key, listener.choices, background.settings(grantId).revision)
        }
        blockedGrant = undefined
        revocationUnconfirmed = false
      } catch {
        outcome = 'storage-unavailable'
      }
    } catch (error) {
      if (error instanceof InvalidAuthorizationGrant && !listener.subject) {
        retryClient = { clientId: callback.clientId, until: Date.now() + CALLBACK_LIFETIME }
      }
      outcome = 'failed'
    } finally {
      operation = undefined
    }
  }

  async function listen(client: ChatGptSignInAttempt['client'], subject?: string, choices?: ChatGptBackgroundChoices) {
    let listener: Pending | undefined
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
      if (listener) void handleCallback(request, response, listener)
      else sendCallbackResponse(response, 400, 'This sign-in attempt is unavailable.')
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    server.on('error', () => {
      if (pending === listener) {
        pending = undefined
        listener?.close()
        outcome = 'failed'
      }
    })
    server.unref()
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('The callback address is unavailable.')
      const attempt = createChatGptSignInAttempt({
        client,
        callbackPort: address.port,
        entropy: { verifier: randomBytes(32), state: randomBytes(32), nonce: randomBytes(32) },
      })
      const timer = setTimeout(() => {
        if (pending !== listener) return
        pending = undefined
        listener?.close()
        outcome = 'timed-out'
      }, CALLBACK_LIFETIME).unref()
      listener = {
        id: randomUUID(),
        choices,
        attempt,
        subject,
        close() {
          clearTimeout(timer)
          server.close()
        },
      }
      pending = listener
    } catch (error) {
      server.close()
      throw error
    }
  }

  async function accountFor(selection: string | undefined) {
    if (selection === 'new') return undefined
    if (!selection) {
      const previous = await store.readSelected()
      return (
        previous && {
          clientId: previous.client_id,
          subject: previous.subject,
          requestConsent: chatGptConnectionStatus(previous).state === 'plan-permission-required',
        }
      )
    }
    const registration = (await store.listRegistrations()).find(value => registrationKey(value) === selection)
    if (!registration) throw new Error('The saved ChatGPT registration is unavailable.')
    const previous = await store.read(registration.clientId, registration.subject)
    return {
      ...registration,
      requestConsent: chatGptConnectionStatus(previous).state === 'plan-permission-required',
    }
  }

  return {
    status,
    profiles,
    background,
    async updateBackground(grantId: string, revision: string, choices: ChatGptBackgroundChoices) {
      const profile = await this.readLookupProfile()
      if (profile?.grantId === grantId) background.update(grantId, profile.key, choices, revision)
      return status()
    },
    get generation() {
      return generation
    },
    async readLookupProfile() {
      const selected = await lookupCredentials().catch(() => undefined)
      return (
        selected && {
          key: registrationKey({ clientId: selected.record.client_id, subject: selected.record.subject }),
          account: selected.record.email,
          grantId: selected.grantId,
        }
      )
    },
    async readLookupAccessToken(profileKey: string, grantId?: string) {
      const selected = await lookupCredentials()
      if (
        selected &&
        (!grantId || grantId === selected.grantId) &&
        registrationKey({ clientId: selected.record.client_id, subject: selected.record.subject }) === profileKey
      ) {
        return selected.record.access_token
      }
    },
    async start(selection?: string, choices?: ChatGptBackgroundChoices): Promise<ChatGptSettingsStatus> {
      if (operation || pending) return status()
      generation++
      background.clear()
      retireChatGptSessions()
      operation = 'starting'
      outcome = undefined
      try {
        let hostId: string
        try {
          hostId = await store.getOrCreateHostId()
          await store.prepareEncryptionKey()
        } catch {
          retryClient = undefined
          outcome = 'storage-unavailable'
          operation = undefined
          return status()
        }
        const account = await accountFor(selection)
        const retry = !selection && retryClient && Date.now() <= retryClient.until ? retryClient.clientId : undefined
        retryClient = undefined
        const clientId = retry ?? account?.clientId
        const client: ChatGptSignInAttempt['client'] = clientId
          ? { kind: 'returning', hostId, clientId, requestConsent: !retry && account?.requestConsent }
          : { kind: 'initial', hostId, agentName: 'AppraiseJS' }
        await listen(client, retry ? undefined : account?.subject, choices)
      } catch {
        outcome = 'failed'
      } finally {
        operation = undefined
      }
      return status()
    },
    async cancel(attemptId = pending?.id) {
      if (!pending || attemptId !== pending.id) return status()
      pending.close()
      pending = undefined
      retryClient = undefined
      outcome = undefined
      return status()
    },
    async disconnect(grantId: string): Promise<ChatGptSettingsStatus> {
      if (operation || pending) return status()
      operation = 'disconnecting'
      try {
        const selected = await store.readSelection()
        if (selected && selected.grantId === grantId) {
          generation++
          background.clear()
          retireChatGptSessions()
          outcome = undefined
          retryClient = undefined
          const { client_id, subject } = selected.record
          const confirmed = await store.disconnect(client_id, subject, {
            grantId,
            async revoke(record) {
              // Token deletion can succeed even if the final directory sync fails.
              // Keep the remote result independently of local cleanup.
              const revoked = await revokeSession(record, fetchProvider)
              revocationUnconfirmed = !revoked
              return revoked
            },
          })
          if (confirmed !== undefined) blockedGrant = undefined
        }
      } catch {
        blockedGrant = grantId
        background.clear()
        retireChatGptSessions()
      } finally {
        operation = undefined
      }
      return status()
    },
  }
}

const host = globalThis as typeof globalThis & {
  appraiseChatGptConnection?: ReturnType<typeof createChatGptConnection>
}

export const chatGptConnection = (host.appraiseChatGptConnection ??= createChatGptConnection(
  createChatGptCredentialStore(path.join(homedir(), '.appraisejs-chatgpt')),
))

export function isChatGptReviewMode() {
  return process.env.APPRAISE_CHATGPT_REVIEW_MODE === '1'
}

export function isChatGptConnectionSupported() {
  return !isChatGptReviewMode() && (platform() === 'darwin' || platform() === 'linux')
}
