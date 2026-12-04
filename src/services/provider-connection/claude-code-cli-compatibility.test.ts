import { createHash } from 'node:crypto'
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('node:os', async importOriginal => ({
  ...(await importOriginal<typeof import('node:os')>()),
  platform: () => 'darwin',
}))
vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: Object.assign(execute, {
    [Symbol.for('nodejs.util.promisify.custom')]: (...args: unknown[]) =>
      new Promise((resolve, reject) =>
        execute(...args, (error: Error | null, stdout: string) =>
          error ? reject(error) : resolve({ stdout, stderr: '' }),
        ),
      ),
  }),
}))

import { journeyArguments, resolveClaudeCodeCli } from './claude-code-cli'

const help = journeyArguments({}, { journeyModel: 'sonnet', journeyEffort: 'low', reportJourneyProgress: () => {} })
  .filter(arg => arg.startsWith('--'))
  .map(flag => `  ${flag}  description\n`)
  .join('')

let directory: string
let source: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-claude-compatibility-test-'))
  source = path.join(directory, 'claude')
  vi.stubEnv('APPRAISE_CLAUDE_CODE_EXECUTABLE', source)
  vi.stubEnv('APPRAISE_CLAUDE_CODE_SHA256', undefined)
  execute.mockImplementation((_command, _args, _options, callback: (error: Error | null, text: string) => void) =>
    callback(null, help),
  )
})

afterEach(async () => {
  vi.unstubAllEnvs()
  execute.mockReset()
  await rm(directory, { recursive: true, force: true })
})

async function writeBuild(bytes: string) {
  await writeFile(source, bytes)
  await chmod(source, 0o700)
  return createHash('sha256').update(bytes).digest('hex')
}

it('checks the staged Anthropic signature and required flags, then binds a digest per build', async () => {
  const first = await writeBuild('first signed build')
  const firstCli = await resolveClaudeCodeCli()
  expect(firstCli?.executableSha256).toBe(first)
  const [signer, args, options] = execute.mock.calls[0]
  expect(signer).toBe('/usr/bin/codesign')
  expect(args).toEqual([
    '--verify',
    '--strict',
    expect.stringMatching(/anchor apple generic.*com\.anthropic\.claude-code.*Q6L2SF6YDW/),
    path.join(options.cwd, 'claude'),
  ])
  expect(options.cwd).not.toBe(directory)
  expect(execute.mock.calls[1][0]).toBe('/usr/bin/sandbox-exec')
  expect(execute.mock.calls[1][2].env.CLAUDE_CONFIG_DIR).toBe(options.cwd)

  const next = await writeBuild('compatible upgrade')
  const nextCli = await resolveClaudeCodeCli()
  expect(nextCli?.executableSha256).toBe(next)
  expect(execute).toHaveBeenCalledTimes(4)
  await expect(firstCli?.run('status')).rejects.toThrow('executable verification failed')
  expect(execute).toHaveBeenCalledTimes(4)
})

it('never probes a build when its signature verification fails', async () => {
  await writeBuild('unsigned build')
  execute.mockImplementationOnce((_command, _args, _options, callback: (error: Error) => void) =>
    callback(new Error('invalid signature')),
  )
  await expect(resolveClaudeCodeCli()).resolves.toBeUndefined()
  expect(execute).toHaveBeenCalledTimes(1)
})

it('rejects a signed build with a missing safety option', async () => {
  await writeBuild('incompatible signed build')
  execute.mockImplementation((_command, _args, _options, callback: (error: Error | null, text: string) => void) =>
    callback(null, help.replace('--safe-mode', '--removed-option')),
  )
  await expect(resolveClaudeCodeCli()).resolves.toBeUndefined()
})

it('preserves an explicit exact pin and rejects bytes that no longer match it', async () => {
  const pinned = await writeBuild('operator pinned build')
  vi.stubEnv('APPRAISE_CLAUDE_CODE_SHA256', pinned)
  const cli = await resolveClaudeCodeCli()
  expect(cli?.executableSha256).toBe(pinned)

  await writeBuild('replacement build')
  await expect(cli?.run('status')).rejects.toThrow('executable verification failed')
  expect(execute).not.toHaveBeenCalled()

  vi.stubEnv('APPRAISE_CLAUDE_CODE_SHA256', 'malformed digest')
  await expect(resolveClaudeCodeCli()).resolves.toBeUndefined()
})
