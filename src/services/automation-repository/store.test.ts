import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { privateGithubDirectory } from '@/services/github-setup/preferences'
import { changeConnection, connection } from './store'

vi.mock('@/services/github-setup/preferences', () => ({ privateGithubDirectory: vi.fn() }))

const project = {
  id: 'project',
  source: 'cookie',
  kind: 'REMOTE_BLACK_BOX',
  displayName: 'Test',
  canonicalIdentity: 'url:https://example.test',
  canonicalPath: null,
  normalizedRemoteOrigin: 'https://example.test',
} as const

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'appraise-store-'))
  vi.mocked(privateGithubDirectory).mockResolvedValue(directory)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('identifies an interrupted lock without reclaiming it or changing saved state', async () => {
  const saved = await changeConnection(project, 'new', async state => {
    state.workflow = true
  })
  const [name] = await readdir(directory)
  const lock = join(directory, name + '.lock')
  await writeFile(lock, '', { mode: 0o600 })
  await utimes(lock, 1, 1)
  const mutate = vi.fn()
  await expect(changeConnection(project, saved.revision, mutate)).rejects.toMatchObject({
    code: 'CONFLICT',
    message: expect.stringContaining(name + '.lock'),
  })
  expect(mutate).not.toHaveBeenCalled()
  expect(await readFile(lock, 'utf8')).toBe('')
  expect(await connection(project)).toEqual(saved)
  await rm(lock)
  await expect(changeConnection(project, saved.revision, mutate)).resolves.toMatchObject({ workflow: true })
})

it('blocks a second writer and releases the lock after a failed update', async () => {
  const second = vi.fn()
  await expect(
    changeConnection(project, 'new', async () => {
      await expect(changeConnection(project, 'new', second)).rejects.toMatchObject({ code: 'CONFLICT' })
      throw new Error('Update failed')
    }),
  ).rejects.toThrow('Update failed')
  expect(second).not.toHaveBeenCalled()
  expect(await readdir(directory)).toEqual([])
})

it('does not report an inaccessible lock directory as a competing update', async () => {
  vi.mocked(privateGithubDirectory).mockResolvedValueOnce(join(directory, 'missing'))
  const mutate = vi.fn()
  await expect(changeConnection(project, 'new', mutate)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(mutate).not.toHaveBeenCalled()
})
