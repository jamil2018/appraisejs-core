import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createWindowsPrivateDirectory, isWindowsPrivate } from './private-storage'

describe.skipIf(process.platform !== 'win32')('Windows private storage', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'appraise-private-é-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const icacls = (...args: string[]) =>
    execFileSync(path.join(process.env.SystemRoot!, 'System32', 'icacls.exe'), args, { stdio: 'ignore' })

  it('creates an owner-only directory whose files stay private', () => {
    const directory = path.join(root, 'private')
    expect(createWindowsPrivateDirectory(directory)).toBe('created')
    expect(createWindowsPrivateDirectory(directory)).toBe('exists')
    writeFileSync(path.join(directory, 'record'), 'x')
    expect(isWindowsPrivate(directory, 'directory')).toBe(true)
    expect(isWindowsPrivate(path.join(directory, 'record'), 'file')).toBe(true)
  })

  it('refuses ordinary, missing and relative entries', () => {
    const ordinary = path.join(root, 'ordinary')
    mkdirSync(ordinary)
    writeFileSync(path.join(ordinary, 'record'), 'x')
    expect(isWindowsPrivate(ordinary, 'directory')).toBe(false)
    expect(isWindowsPrivate(path.join(ordinary, 'record'), 'file')).toBe(false)
    expect(isWindowsPrivate(path.join(root, 'missing'), 'file')).toBe(false)
    expect(isWindowsPrivate('ordinary', 'directory')).toBe(false)
  })

  it('refuses access granted to anyone else', () => {
    const directory = path.join(root, 'private')
    createWindowsPrivateDirectory(directory)
    const file = path.join(directory, 'record')
    writeFileSync(file, 'x')
    icacls(file, '/grant', '*S-1-5-32-545:R')
    expect(isWindowsPrivate(file, 'file')).toBe(false)
    expect(isWindowsPrivate(directory, 'directory')).toBe(true)
    icacls(directory, '/grant', '*S-1-5-32-545:R')
    expect(isWindowsPrivate(directory, 'directory')).toBe(false)
  })
})
