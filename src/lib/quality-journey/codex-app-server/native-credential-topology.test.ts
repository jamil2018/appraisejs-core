import { chmod, link, lstat, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeNativeCredential, linkNativeCredential, unlinkNativeCredential } from './native-credential-topology'

let root: string
let credential: string
let linked: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'appraise-credential-link-'))
  credential = path.join(root, 'auth.json')
  linked = path.join(root, 'linked.json')
  await writeFile(credential, 'synthetic', { mode: 0o600 })
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('Codex credential link', () => {
  it('links the private credential for one run and removes only the link', async () => {
    const original = linkNativeCredential(describeNativeCredential(credential), linked)
    expect((await lstat(linked)).isSymbolicLink()).toBe(true)
    unlinkNativeCredential(original)
    await expect(lstat(linked)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(credential, 'utf8')).toBe('synthetic')
  })

  it('refuses credentials that other users can read, symbolic links and hard links', async () => {
    await symlink(credential, linked)
    expect(() => describeNativeCredential(linked)).toThrow('refused')
    await unlink(linked)
    await link(credential, linked)
    expect(() => describeNativeCredential(credential)).toThrow('refused')
    await unlink(linked)
    await chmod(credential, 0o644)
    expect(() => describeNativeCredential(credential)).toThrow('refused')
  })

  it('refuses a credential that changed after it was checked', async () => {
    const checked = describeNativeCredential(credential)
    await writeFile(credential, 'synthetic replacement')
    expect(() => linkNativeCredential(checked, linked)).toThrow('refused')
    await expect(lstat(linked)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves a replaced link in place', async () => {
    const original = linkNativeCredential(describeNativeCredential(credential), linked)
    await unlink(linked)
    await symlink(path.join(root, 'other.json'), linked)
    expect(() => unlinkNativeCredential(original)).toThrow('refused')
    expect((await lstat(linked)).isSymbolicLink()).toBe(true)
  })
})
