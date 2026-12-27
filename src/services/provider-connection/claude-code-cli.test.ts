import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  claudeCodeRuntimePaths,
  assertClaudeCodeJourneyRequest,
  journeyArguments,
  lookupSandboxArguments,
  runOwnedJourneyCommand,
} from './claude-code-cli'

const options = { cwd: tmpdir(), env: { NODE_ENV: 'test' as const, PATH: '/usr/bin:/bin' } }

it('admits the complete canonical triage input and rejects oversized requests', () => {
  expect(() => assertClaudeCodeJourneyRequest('x'.repeat(2_000_000))).not.toThrow()
  expect(() => assertClaudeCodeJourneyRequest('x'.repeat(2 * 1024 * 1024 + 1))).toThrow('input is invalid')
  expect(() => assertClaudeCodeJourneyRequest('prompt', { description: 'x'.repeat(64 * 1024) })).toThrow(
    'schema is too large',
  )
})

it('passes only selected supported model and effort flags to Claude Code', () => {
  const args = journeyArguments(undefined, { journeyModel: 'sonnet', journeyEffort: 'low' })
  expect(args).toContain('--model')
  expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'sonnet'])
  expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', 'low'])
  expect(journeyArguments()).not.toContain('--model')
  expect(journeyArguments()).not.toContain('--effort')
  expect(() => journeyArguments(undefined, { journeyModel: 'gpt-6.1-sol' })).toThrow('unavailable')
  const streaming = journeyArguments({}, { reportJourneyProgress: () => {} })
  expect(streaming).toContain('--include-partial-messages')
  expect(streaming).toContain('--verbose')
  expect(streaming[streaming.indexOf('--output-format') + 1]).toBe('stream-json')
  expect(streaming).toContain('--json-schema')
})

it('streams only top-level Claude chat text before the verified terminal reply', async () => {
  const first = Promise.withResolvers<string>()
  const updates: string[] = []
  const terminal = { type: 'result', subtype: 'success', is_error: false, result: 'Hello, world.' }
  const delta = (type: string, text: string, parent_tool_use_id?: string) => ({
    type: 'stream_event',
    parent_tool_use_id,
    event: { type: 'content_block_delta', delta: { type, text } },
  })
  const lines = [
    { type: 'system', subtype: 'init' },
    delta('thinking_delta', 'private reasoning'),
    delta('text_delta', 'nested', 'child'),
    delta('text_delta', 'Hello, '),
    delta('text_delta', 'world.'),
  ]
    .map(value => JSON.stringify(value) + '\n')
    .join('')
  let complete = false
  const reply = runOwnedJourneyCommand(
    process.execPath,
    [
      '-e',
      `process.stdout.write(${JSON.stringify(lines)}); setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify(terminal))}), 150);`,
    ],
    {
      ...options,
      onChatText: text => {
        updates.push(text)
        first.resolve(text)
      },
    },
    'fixture',
  ).then(value => {
    complete = true
    return value
  })
  expect(await first.promise).toBe('Hello, ')
  expect(complete).toBe(false)
  expect(await reply).toEqual({ exitCode: 0, output: JSON.stringify(terminal) })
  expect(updates).toEqual(['Hello, ', 'world.'])
  const args = journeyArguments(undefined, { onChatText: () => {} })
  expect(args).toContain('--include-partial-messages')
  expect(args).not.toContain('--json-schema')
})

describe('owned Claude Code Journey child', () => {
  it('publishes tagged assistant text from partial events before returning the terminal result', async () => {
    const message = Promise.withResolvers<string>()
    const updates: unknown[] = []
    const terminal = { type: 'result', subtype: 'success', is_error: false, structured_output: { ready: true } }
    const delta = (type: string, text: string, parent_tool_use_id?: string) => ({
      type: 'stream_event',
      parent_tool_use_id,
      event: { type: 'content_block_delta', delta: { type, text } },
    })
    const lines = [
      { type: 'system', subtype: 'init' },
      { type: 'stream_event', event: { type: 'message_start' } },
      delta('thinking_delta', '[Journey update]Private thinking[/Journey update]'),
      delta('text_delta', '[Journey update]Nested assistant[/Journey update]', 'child'),
      delta('text_delta', '[Journey up'),
      delta('text_delta', 'date]I’m checking the booking brief.[/Journey update]'),
      delta('text_delta', '{"privateProposal":true}'),
    ].map(value => JSON.stringify(value) + '\n')
    let complete = false
    const reply = runOwnedJourneyCommand(
      process.execPath,
      [
        '-e',
        `const text = ${JSON.stringify(lines.join(''))};
         process.stdout.write(text.slice(0, 19));
         setTimeout(() => process.stdout.write(text.slice(19)), 15);
         setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify(terminal))}), 200);`,
      ],
      {
        ...options,
        reportJourneyProgress: update => {
          updates.push(update)
          if (typeof update !== 'string') message.resolve(update.text)
        },
      },
      'fixture',
    ).then(result => {
      complete = true
      return result
    })
    expect(await message.promise).toBe('I’m checking the booking brief.')
    expect(complete).toBe(false)
    expect(await reply).toEqual({ exitCode: 0, output: JSON.stringify(terminal) })
    expect(updates).toEqual([
      'SENDING_REQUEST',
      'REQUEST_SENT',
      'TURN_STARTED',
      'RESPONSE_STARTED',
      { kind: 'COMMENTARY', text: 'I’m checking the booking brief.' },
    ])
  })

  it('accepts a closed, bounded process with no surviving child group', async () => {
    const reply = await runOwnedJourneyCommand(
      process.execPath,
      ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("ok"))'],
      options,
      'fixture',
    )
    expect(reply).toEqual({ exitCode: 0, output: 'ok' })
  })

  it('rejects an interrupted process as unknown', async () => {
    const controller = new AbortController()
    const call = runOwnedJourneyCommand(
      process.execPath,
      ['-e', 'process.stdin.resume(); setTimeout(() => process.stdout.write("late"), 10_000)'],
      { ...options, signal: controller.signal },
      'fixture',
    )
    controller.abort()
    await expect(call).rejects.toThrow('Claude Code Journey outcome is unknown.')
  })

  it.each([path.join(tmpdir(), randomUUID()), `${process.execPath}/missing`])(
    'handles a spawn failure before Node assigns a process ID',
    async executable => {
      await expect(runOwnedJourneyCommand(executable, [], options, 'fixture')).rejects.toThrow(
        'Claude Code Journey outcome is unknown.',
      )
    },
  )

  it('rejects output over the bound', async () => {
    await expect(
      runOwnedJourneyCommand(
        process.execPath,
        ['-e', 'process.stdout.write("x".repeat(1024 * 1024 + 1))'],
        options,
        'fixture',
      ),
    ).rejects.toThrow('Claude Code Journey outcome is unknown.')
  })

  it('rejects an apparent success with a surviving descendant', async () => {
    await expect(
      runOwnedJourneyCommand(
        process.execPath,
        [
          '-e',
          'require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { stdio: "ignore" }).unref(); process.stdout.write("ok")',
        ],
        options,
        'fixture',
      ),
    ).rejects.toThrow('Claude Code Journey outcome is unknown.')
  }, 15_000)
})

it('keeps Claude configuration isolated when using the macOS login home', () => {
  const isolated = path.join(tmpdir(), 'review-home')
  const profile = path.join(isolated, '.appraise-claude-code')
  vi.stubEnv('HOME', isolated)
  try {
    vi.stubEnv('APPRAISE_CLAUDE_USE_LOGIN_HOME', '0')
    expect(claudeCodeRuntimePaths(profile).environment).toEqual({ HOME: isolated, CLAUDE_CONFIG_DIR: profile })
    vi.stubEnv('APPRAISE_CLAUDE_USE_LOGIN_HOME', '1')
    const login = userInfo().homedir
    expect(claudeCodeRuntimePaths(profile)).toEqual({
      environment: { HOME: login, CLAUDE_CONFIG_DIR: profile },
      loginKeychain: path.join(login, 'Library', 'Keychains', 'login.keychain-db'),
    })
  } finally {
    vi.unstubAllEnvs()
  }
})

// Claude Code saves a renewed sign-in with this macOS tool, from inside the lookup sandbox.
describe.runIf(process.platform === 'darwin')('macOS sign-in renewal', () => {
  const security = '/usr/bin/security'

  function throwawayKeychain() {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'appraise-keychain-test-'))
    const [keychains, profile, scratch] = ['Keychains', 'profile', 'scratch'].map(name => path.join(root, name))
    for (const directory of [keychains, profile, scratch]) mkdirSync(directory, { mode: 0o700 })
    // macOS adds a new keychain called “login” to the user's search list, so this one has another name.
    const loginKeychain = path.join(keychains, 'test.keychain-db')
    const password = randomUUID()
    for (const args of [['create-keychain'], ['unlock-keychain']])
      expect(spawnSync(security, [...args, '-p', password, loginKeychain]).status).toBe(0)
    const sandboxed = (args: string[]) =>
      spawnSync(
        '/usr/bin/sandbox-exec',
        [
          ...lookupSandboxArguments({ executable: security, profile, loginKeychain, scratch, egress: 'localhost:9' }),
          ...args,
        ],
        { cwd: scratch, encoding: 'utf8', timeout: 10_000 },
      )
    return { root, keychains, loginKeychain, sandboxed }
  }

  it('saves to the login keychain and nowhere else beside it', () => {
    const { root, keychains, loginKeychain, sandboxed } = throwawayKeychain()
    try {
      const item = ['-a', 'tester', '-s', 'Appraise sandbox test']
      for (const value of ['first', 'renewed']) {
        const saved = sandboxed(['add-generic-password', '-U', ...item, '-w', value, loginKeychain])
        expect(saved.stderr).toBe('')
        expect(saved.status).toBe(0)
      }
      expect(sandboxed(['find-generic-password', ...item, '-w', loginKeychain]).stdout).toBe('renewed\n')

      const other = path.join(keychains, 'other.keychain-db')
      expect(sandboxed(['create-keychain', '-p', 'unused', other]).status).not.toBe(0)
      expect(existsSync(other)).toBe(false)
    } finally {
      spawnSync(security, ['delete-keychain', loginKeychain])
      rmSync(root, { recursive: true, force: true })
    }
  })
})
