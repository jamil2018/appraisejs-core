import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { appManagedAnalysisCredential } from './app-managed-analysis-credential'

let root: string
let client: PrismaClient
beforeEach(async () => {
  root = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-analysis-key-'))
  const file = path.join(root, 'dev.db')
  await writeFile(file, '')
  client = { $queryRawUnsafe: async () => [{ name: 'main', file }] } as unknown as PrismaClient
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('derives one stable credential for each binding', async () => {
  const first = await appManagedAnalysisCredential({ attempt: 'one' }, client)
  expect(first).toMatch(/^[a-f0-9]{64}$/)
  expect(await appManagedAnalysisCredential({ attempt: 'one' }, client)).toBe(first)
  expect(await appManagedAnalysisCredential({ attempt: 'two' }, client)).not.toBe(first)
})

it('refuses a key that another user can read', async () => {
  await appManagedAnalysisCredential({ attempt: 'one' }, client)
  const key = path.join(root, '.appraisejs-local-analysis', 'owner.key')
  if (process.platform === 'win32') execFileSync('icacls.exe', [key, '/grant', '*S-1-5-32-545:R'], { stdio: 'ignore' })
  else await chmod(key, 0o644)
  await expect(appManagedAnalysisCredential({ attempt: 'one' }, client)).rejects.toThrow(/unavailable/)
})
