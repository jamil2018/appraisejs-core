import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { vi } from 'vitest'

import { createChatGptConnection } from '@/services/provider-connection/chatgpt-connection-service'
import { createChatGptCredentialStore } from '@/services/provider-connection/chatgpt-credential-store'
import type { ProviderSecretVault } from '@/services/provider-connection/provider-secret-vault'

const secrets = new Map<string, Buffer>()
const fixtureVault: ProviderSecretVault = {
  async read(id) {
    const secret = secrets.get(id)
    return secret && Buffer.from(secret)
  },
  async create(id, secret) {
    if (secrets.has(id)) throw new Error('existing key')
    secrets.set(id, Buffer.from(secret))
  },
  async remove(id) {
    secrets.delete(id)
  },
}

function createFixtureStore(directory: string, vault: ProviderSecretVault = fixtureVault) {
  return createChatGptCredentialStore(directory, vault)
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'RS256', use: 'sig' }] }

function signedIdToken(nonce: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ alg: 'RS256', kid: 'synthetic' })
  const iat = Math.floor(Date.now() / 1000)
  const payload = encode({
    iss: 'https://auth.openai.com',
    aud: 'oaiapp_synthetic',
    iat,
    exp: iat + 3600,
    nonce,
    sub: 'synthetic-subject',
  })
  const body = `${header}.${payload}`
  return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`
}

async function setup(vault: ProviderSecretVault = fixtureVault) {
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-oauth-test-'))
  const store = createFixtureStore(directory, vault)
  const fetchProvider = vi.fn<typeof fetch>()
  const connection = createChatGptConnection(store, fetchProvider)
  const dispose = async () => {
    await connection.cancel()
    await rm(directory, { recursive: true, force: true })
  }
  return { directory, store, connection, fetchProvider, dispose }
}

function completeSyntheticAuthorization(fetchProvider: ReturnType<typeof vi.fn<typeof fetch>>, nonce: string) {
  fetchProvider
    .mockResolvedValueOnce(
      Response.json({
        id_token: signedIdToken(nonce),
        access_token: 'synthetic-access',
        refresh_token: 'synthetic-refresh',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid offline_access resource.invoke chatgpt.tokens.use.direct',
      }),
    )
    .mockResolvedValueOnce(Response.json(jwks))
}

function callbackFrom(authorization: { state: string } | { state: 'awaiting-consent'; authorizationUrl: string }) {
  if (!('authorizationUrl' in authorization)) throw new Error('expected pending local authorization')
  const parameters = new URL(authorization.authorizationUrl).searchParams
  const callback = new URL(parameters.get('redirect_uri')!)
  callback.searchParams.set('state', parameters.get('state')!)
  return { parameters, callback }
}

function discovery() {
  return Response.json({
    issuer: 'https://auth.openai.com',
    revocation_endpoint: 'https://auth.openai.com/fixture-revoke',
  })
}

function authorize(callback: URL) {
  callback.searchParams.set('code', 'synthetic-code')
  callback.searchParams.set('client_id', 'oaiapp_synthetic')
  return fetch(callback)
}

export {
  setup,
  fixtureVault,
  createFixtureStore,
  jwks,
  signedIdToken,
  callbackFrom,
  authorize,
  completeSyntheticAuthorization,
  discovery,
}
