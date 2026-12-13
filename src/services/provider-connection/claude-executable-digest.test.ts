import { createHash } from 'node:crypto'
import { mkdtemp, rm, symlink, writeFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { checkClaudeExecutable, hashClaudeExecutable } from './claude-executable-digest'

it('reads all chunks and rejects a same-path replacement even with identical bytes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'appraise-hash-'))
  const file = path.join(dir, 'image')
  const bytes = Buffer.alloc(2 ** 20 + 7, 13)
  try {
    await writeFile(file, bytes)
    const proof = await hashClaudeExecutable(file, bytes.length)
    expect(await checkClaudeExecutable(file, proof)).toBe(createHash('sha256').update(bytes).digest('hex'))
    await writeFile(file + '.new', bytes)
    await rename(file + '.new', file)
    await expect(checkClaudeExecutable(file, proof)).rejects.toThrow('changed before dispatch')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('fails closed on missing, oversized, empty, or symlinked files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'appraise-hash-'))
  const file = path.join(dir, 'image')
  try {
    await expect(hashClaudeExecutable(file, 10)).rejects.toThrow('verification failed')
    await writeFile(file, '')
    await expect(hashClaudeExecutable(file, 10)).rejects.toThrow('verification failed')
    await writeFile(file, 'abc')
    await expect(hashClaudeExecutable(file, 2)).rejects.toThrow('verification failed')
    await symlink(file, file + '.link')
    await expect(hashClaudeExecutable(file + '.link', 10)).rejects.toThrow('verification failed')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
