import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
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
  .concat(['--session-id', '--resume'])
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

  const standby = await cli?.prepareChat?.()
  await writeBuild('replacement build')
  await expect(standby?.run({ input: 'never sent' })).rejects.toThrow('executable changed before dispatch')
  await expect(resolveClaudeCodeCli()).resolves.toBeUndefined()
  await standby?.dispose()
  await expect(cli?.run('status')).rejects.toThrow('executable verification failed')
  expect(execute).not.toHaveBeenCalled()

  vi.stubEnv('APPRAISE_CLAUDE_CODE_SHA256', 'malformed digest')
  await expect(resolveClaudeCodeCli()).resolves.toBeUndefined()
})

it('expires an unused staged Chat image and rejects a source switch before dispatch', async () => {
  await writeBuild('signed image for Chat')
  const cli = await resolveClaudeCodeCli()
  vi.useFakeTimers()
  const unused = await cli?.prepareChat?.()
  expect(unused).toBeDefined()
  try {
    await vi.advanceTimersByTimeAsync(60_001)
    await expect(unused?.run({ input: 'hello' })).rejects.toThrow('prepared image expired')
  } finally {
    vi.useRealTimers()
    await unused?.dispose()
  }

  const ready = await cli?.prepareChat?.()
  expect(ready).toBeDefined()
  const replacement = path.join(directory, 'replacement-claude')
  await writeFile(replacement, 'different image')
  await chmod(replacement, 0o700)
  vi.stubEnv('APPRAISE_CLAUDE_CODE_EXECUTABLE', replacement)
  await expect(ready?.run({ input: 'hello' })).rejects.toThrow('executable changed before dispatch')
  await ready?.dispose()
})

it('removes a prepared image when the send is cancelled before dispatch', async () => {
  await writeBuild('signed image for cancellation')
  const cli = await resolveClaudeCodeCli()
  const before = new Set(
    (await readdir(await realpath(tmpdir()))).filter(name => name.startsWith('appraise-claude-chat-')),
  )
  const prepared = await cli?.prepareChat?.()
  expect(prepared).toBeDefined()
  const signal = AbortSignal.abort(new Error('cancelled'))
  await expect(prepared?.run({ input: 'hello', signal })).rejects.toThrow('cancelled')
  const after = (await readdir(await realpath(tmpdir()))).filter(name => name.startsWith('appraise-claude-chat-'))
  expect(after.filter(name => !before.has(name))).toEqual([])
})

it('primes only verified standby images with an offline version check outside the profile and prompt directory', async () => {
  await writeBuild('standby copy')
  const cli = await resolveClaudeCodeCli()
  execute.mockClear()
  const cold = await cli?.prepareChat?.()
  await cold?.dispose()
  expect(execute).not.toHaveBeenCalled()
  const ready = await cli?.prepareChat?.(true)
  try {
    expect(execute).toHaveBeenCalledOnce()
    const [program, args, options] = execute.mock.calls[0]
    expect(program).toBe('/usr/bin/sandbox-exec')
    expect(args.at(-1)).toBe('--version')
    expect(args.at(-3)).toContain('(deny network* process-exec file-write*)')
    expect(options.env.HOME).toBe(options.cwd)
    expect(options.env.CLAUDE_CONFIG_DIR).toBe(options.cwd)
    expect(path.dirname(args.at(-2))).not.toBe(options.cwd)
    await expect(readdir(options.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
    await chmod(args.at(-2), 0o700)
    await expect(ready?.status?.()).rejects.toThrow('changed before dispatch')
    expect(execute).toHaveBeenCalledOnce()
  } finally {
    await ready?.dispose()
  }
})

it('rechecks a reusable Journey image with isolated scratch space and refuses a changed installation', async () => {
  vi.stubEnv('HOME', directory)
  vi.stubEnv('APPRAISE_CLAUDE_USE_LOGIN_HOME', undefined)
  await writeBuild('approved Journey image')
  const cli = await resolveClaudeCodeCli()
  const prepared = await cli!.prepareJourney!()
  execute.mockClear()
  execute.mockImplementation((_cmd, _args, options, callback) =>
    callback(null, JSON.stringify({ configDirectory: options.env.CLAUDE_CONFIG_DIR })),
  )
  try {
    await prepared.status()
    await prepared.status()
    const [[, args, first], [, otherArgs, second]] = execute.mock.calls
    expect(args.at(-3)).toBe(otherArgs.at(-3))
    expect(first.cwd).not.toBe(second.cwd)
    expect(first.cwd).not.toBe(path.dirname(args.at(-3)))
    await expect(readdir(first.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readdir(second.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(path.dirname(args.at(-3)))).toEqual(['claude'])
    await writeBuild('replacement Journey image')
    await expect(prepared.run({ input: 'never sent' })).rejects.toThrow('executable changed before dispatch')
    expect(execute).toHaveBeenCalledTimes(2)
  } finally {
    await prepared.dispose()
  }
  await expect(prepared.status()).rejects.toThrow('no longer available')
  await expect(readdir(path.dirname(execute.mock.calls[0][1].at(-3)))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['staged', 'installed'])(
  'requires fresh %s bytes at inference even after a successful account check',
  async target => {
    vi.stubEnv('HOME', directory)
    await writeBuild('approved image')
    const cli = await resolveClaudeCodeCli()
    const ready = await cli?.prepareChat?.(true)
    const staged = execute.mock.calls.at(-1)?.[1].at(-2)
    try {
      execute.mockImplementationOnce((_cmd, _args, options, callback) =>
        callback(null, JSON.stringify({ configDirectory: options.env.CLAUDE_CONFIG_DIR })),
      )
      await ready?.status?.()
      execute.mockClear()
      if (target === 'staged') {
        await chmod(staged, 0o700)
        await writeFile(staged, 'modified image')
        await chmod(staged, 0o500)
      } else {
        await writeBuild('modified image')
      }
      await expect(ready?.run({ input: 'never sent' })).rejects.toThrow(
        target === 'staged' ? 'executable verification failed' : 'executable changed before dispatch',
      )
      expect(execute).not.toHaveBeenCalled()
    } finally {
      await ready?.dispose()
    }
  },
)

it('launches only the selected native login in the same isolated profile, without ambient credentials', async () => {
  vi.stubEnv('HOME', directory)
  vi.stubEnv('ANTHROPIC_CONFIG_DIR', directory)
  vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic')
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'synthetic')
  const profile = path.join(directory, '.appraise-claude-code')
  await writeBuild('signed login image')
  const cli = await resolveClaudeCodeCli()
  execute.mockClear()
  execute.mockImplementation((_cmd, _args, _options, callback) =>
    callback(null, JSON.stringify({ configDirectory: profile })),
  )
  await cli!.run('login')
  await cli!.run('login', { consoleLogin: true })
  await cli!.run('status')
  await cli!.run('logout')
  expect(execute.mock.calls.map(([, args]) => args.slice(args.indexOf('auth')))).toEqual([
    ['auth', 'login'],
    ['auth', 'login', '--console'],
    ['auth', 'status'],
    ['auth', 'logout'],
  ])
  for (const [program, args, options] of execute.mock.calls) {
    expect(program).toBe('/usr/bin/sandbox-exec')
    expect(args[1]).toContain('credentials')
    expect(options.env.CLAUDE_CONFIG_DIR).toBe(profile)
    expect(options.env.ANTHROPIC_CONFIG_DIR).toBe(path.join(profile, 'anthropic'))
    expect(options.env).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(options.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
  }
  execute.mockImplementationOnce((_cmd, _args, _options, callback) =>
    callback(null, JSON.stringify({ configDirectory: directory })),
  )
  await expect(cli!.run('status')).rejects.toThrow('private Appraise profile')
})
