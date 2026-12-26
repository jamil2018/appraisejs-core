import { randomBytes, randomUUID } from 'node:crypto'
import { Entry } from '@napi-rs/keyring'
import { describe, expect, it } from 'vitest'

import { providerSecretVault } from './provider-secret-vault'

describe.skipIf(process.platform !== 'win32')('Windows Credential Manager vault', () => {
  it('stores one key, refuses to replace it and removes it', async () => {
    const id = randomUUID()
    const secret = randomBytes(32)
    try {
      expect(await providerSecretVault.read(id)).toBeUndefined()
      await providerSecretVault.create(id, secret)
      expect(await providerSecretVault.read(id)).toEqual(secret)
      await expect(providerSecretVault.create(id, randomBytes(32))).rejects.toThrow(/vault is unavailable/)
      expect(await providerSecretVault.read(id)).toEqual(secret)
    } finally {
      await providerSecretVault.remove(id)
    }
    expect(await providerSecretVault.read(id)).toBeUndefined()
    await expect(providerSecretVault.remove(id)).resolves.toBeUndefined()
  })

  it('refuses a malformed entry and an invalid identifier', async () => {
    const id = randomUUID()
    const entry = new Entry('com.appraisejs.provider-secret', id)
    entry.setPassword('not-a-key')
    try {
      await expect(providerSecretVault.read(id)).rejects.toThrow(/vault is unavailable/)
    } finally {
      entry.deletePassword()
    }
    await expect(providerSecretVault.read('../other')).rejects.toThrow(/vault is unavailable/)
  })
})
