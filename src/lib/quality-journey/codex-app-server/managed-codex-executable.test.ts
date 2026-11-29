import { beforeEach, expect, it, vi } from 'vitest'

import { stageManagedCodexExecutable } from './managed-codex-executable'

const mocks = vi.hoisted(() => ({ cp: vi.fn(), lstat: vi.fn(), realpath: vi.fn(), platform: vi.fn(), run: vi.fn() }))
vi.mock('node:fs/promises', () => ({ cp: mocks.cp, lstat: mocks.lstat, realpath: mocks.realpath }))
vi.mock('node:os', () => ({ platform: mocks.platform }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: mocks.run }) }
})

const root = '/private/tmp/appraise-managed-codex-test'
const stagedBundle = `${root}/CodexCLI.app`
const stagedExecutable = `${stagedBundle}/Contents/MacOS/codex`
const help = `
  -s, --sandbox <MODE>
      --ignore-rules
      --ephemeral
      --skip-git-repo-check
      --json
      --color <COLOR>
      --output-schema <FILE>
`

beforeEach(() => {
  vi.resetAllMocks()
  mocks.platform.mockReturnValue('darwin')
  mocks.realpath.mockImplementation(async value => value)
  mocks.lstat.mockResolvedValue({ isFile: () => true, mode: 0o755 })
  mocks.run.mockImplementation(async file => ({ stdout: file === stagedExecutable ? help : '' }))
})

it('checks the publisher and then probes the same privately staged bundle without inherited credentials', async () => {
  await expect(stageManagedCodexExecutable(root)).resolves.toBe(stagedExecutable)
  expect(mocks.cp).toHaveBeenCalledWith(expect.stringMatching(/\/CodexCLI\.app$/), stagedBundle, expect.any(Object))
  expect(mocks.run.mock.calls.map(([file]) => file)).toEqual([
    '/usr/bin/codesign',
    '/usr/bin/codesign',
    stagedExecutable,
  ])
  expect(mocks.run.mock.calls[0]![1]).toEqual(['--verify', '--deep', '--strict', stagedBundle])
  const [, signatureArgs] = mocks.run.mock.calls[1]!
  expect(signatureArgs).toEqual([
    '--verify',
    '--strict',
    expect.stringMatching(/^-R=anchor apple generic/),
    stagedBundle,
    stagedExecutable,
  ])
  expect(signatureArgs[2]).toContain('identifier "codex"')
  expect(signatureArgs[2]).toContain('certificate leaf[subject.OU] = "2DC432GLL2"')
  expect(mocks.run.mock.calls[2]![1]).toEqual(['exec', '--help'])
  expect(mocks.run.mock.calls[2]![2].env).toEqual({
    HOME: root,
    CODEX_HOME: root,
    TMPDIR: root,
    LANG: 'C.UTF-8',
    NODE_ENV: 'production',
  })
})

it('refuses an untrusted publisher before executing the candidate', async () => {
  mocks.run.mockRejectedValueOnce(new Error('invalid signature'))
  await expect(stageManagedCodexExecutable(root)).rejects.toThrow('invalid signature')
  expect(mocks.run).toHaveBeenCalledOnce()
})

it('refuses a signed CLI lacking the required structured output option', async () => {
  mocks.run.mockImplementation(async file => ({
    stdout: file === stagedExecutable ? help.replace('--output-schema', '--other') : '',
  }))
  await expect(stageManagedCodexExecutable(root)).rejects.toThrow('does not support the required exec options')
})

it('refuses a staged executable that resolves outside the bundle', async () => {
  mocks.realpath.mockImplementation(async value => (value === stagedExecutable ? '/outside/codex' : value))
  await expect(stageManagedCodexExecutable(root)).rejects.toThrow('not canonical')
  expect(mocks.run).not.toHaveBeenCalled()
})
