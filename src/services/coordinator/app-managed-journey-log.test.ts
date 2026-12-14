import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logManagedJourney } from './app-managed-journey-log'

const context = { journeyId: 'private-journey', attemptId: 'private-attempt' }
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('managed Journey diagnostics', () => {
  it('emits only fixed categories and correlates events without raw values', () => {
    vi.stubEnv('APPRAISE_JOURNEY_DEBUG', 'true')
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const sensitive = {
      ...context,
      provider: 'private-account',
      stage: 'private-stage',
      role: 'private-role',
      reason: 'private-reason',
      prompt: 'private-prompt',
      issueCode: 'private-category',
      error: Object.assign(new Error('private-message'), { code: 'private-code' }),
    }
    logManagedJourney('validation.failed', sensitive)
    logManagedJourney('validation.rejected', { ...context, issueCode: 'RESOURCE_INDEX', issueCount: 2 })
    logManagedJourney('private-event' as never, context)
    expect(info).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(info.mock.calls)).not.toContain('private')
    const [first, second] = info.mock.calls.map(([line]) => JSON.parse(line))
    expect(first).toMatchObject({ code: 'UNEXPECTED', attempt: expect.stringMatching(/^[a-f0-9]{16}$/) })
    expect(second).toMatchObject({
      journey: first.journey,
      attempt: first.attempt,
      issueCode: 'RESOURCE_INDEX',
      issueCount: 2,
    })
  })

  it('keeps ordinary activity quiet and tolerates unavailable console output', () => {
    vi.stubEnv('APPRAISE_JOURNEY_DEBUG', undefined)
    const info = vi.spyOn(console, 'info')
    logManagedJourney('role.started', context)
    expect(info).not.toHaveBeenCalled()
    vi.spyOn(console, 'error').mockImplementation(() => {
      throw new Error('closed')
    })
    expect(() => logManagedJourney('queue.failed', context)).not.toThrow()
  })

  it.skipIf(!process.getuid)('bounds the private default file and refuses symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'journey-log-'))
    const directory = join(root, '.appraisejs')
    const file = join(directory, 'journey.jsonl')
    const example = join(root, 'example')
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('APPRAISE_JOURNEY_DEBUG', undefined)
    try {
      await logManagedJourney('dispatch.pending', context)
      expect((await stat(file)).mode & 0o777).toBe(0o600)
      await writeFile(file, 'x'.repeat(2 * 1024 * 1024))
      await logManagedJourney('dispatch.timeout', context)
      const line = await readFile(file, 'utf8')
      expect(JSON.parse(line)).toMatchObject({ event: 'dispatch.timeout' })
      expect(line).not.toContain('private')
      await writeFile(example, 'untouched', { mode: 0o600 })
      await rm(file)
      await symlink(example, file)
      await logManagedJourney('dispatch.failed', context)
      expect(await readFile(example, 'utf8')).toBe('untouched')
      await rm(directory, { recursive: true })
      await symlink(root, directory)
      await logManagedJourney('dispatch.failed', context)
      await expect(stat(join(root, 'journey.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
