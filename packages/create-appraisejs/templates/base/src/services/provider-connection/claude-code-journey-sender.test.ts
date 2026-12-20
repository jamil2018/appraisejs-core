import { describe, expect, it, vi } from 'vitest'

import {
  ClaudeCodeJourneyFailure,
  type ClaudeCodeCli,
  type ClaudeCodeReply,
  type ClaudeCodeRunOptions,
} from './claude-code-cli'
import { createClaudeCodeConnection } from './claude-code-connection-service'
import { classifyClaudeCodeJourneyFailure, createClaudeCodeJourneySender } from './claude-code-journey-sender'
import { journeyRuntimeIdleMs, type JourneyRuntimeScope } from './journey-runtime'
import { createClaudeCodeJourneyStream } from './claude-code-journey-stream'

const image = 'a'.repeat(64)
const scope = { targetProjectId: 'project', journeyId: 'journey', model: 'opus', effort: 'high' }
const preferences = { managedWorkerModel: 'opus', managedWorkerEffort: 'high' } as const

function statusReply(email: string, loggedIn = true): ClaudeCodeReply {
  return {
    exitCode: loggedIn ? 0 : 1,
    output: JSON.stringify({
      loggedIn,
      email,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      subscriptionType: 'pro',
    }),
  }
}

function result(value: unknown, structured = false): ClaudeCodeReply {
  return {
    exitCode: 0,
    output: JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      ...(structured ? { structured_output: value } : { result: JSON.stringify(value) }),
    }),
  }
}

function scopedFixture() {
  const runtime = { digest: image, email: 'fixture@example.test' }
  const dispose = vi.fn(async () => {})
  const status = vi.fn(async () => statusReply(runtime.email))
  const print = vi.fn(async (options: ClaudeCodeRunOptions) => result({ role: options.input }))
  const prepareJourney = vi.fn(async () => ({ status, run: print, dispose }))
  const run = vi.fn<ClaudeCodeCli['run']>(async command => {
    if (command === 'logout') runtime.email = ''
    return command === 'status' ? statusReply(runtime.email, !!runtime.email) : { exitCode: 0, output: '' }
  })
  const resolve = vi.fn(async () => ({ executableSha256: runtime.digest, run, prepareJourney }))
  const connection = createClaudeCodeConnection(resolve)
  const bind = (owner: JourneyRuntimeScope = scope) =>
    createClaudeCodeJourneySender(() => connection.bindJourney(false, owner))
  return { runtime, dispose, status, print, prepareJourney, run, resolve, connection, bind }
}

describe('Claude Code Journey runtime', () => {
  it('reuses only a staged executable across roles and verifies live identity before every isolated print', async () => {
    const f = scopedFixture()
    const progress = vi.fn()
    const first = await f.bind()
    expect(first.cleanupVerified()).toBe(false)
    expect(await first.run('analysis', undefined, preferences, undefined, progress)).toBe('{"role":"analysis"}')
    expect(first.cleanupVerified()).toBe(true)
    const second = await f.bind()
    expect(second.identity).toEqual(first.identity)
    expect(second.cleanupVerified()).toBe(false)
    expect(await second.run('designer', undefined, preferences, undefined, progress)).toBe('{"role":"designer"}')
    expect(f.prepareJourney).toHaveBeenCalledOnce()
    expect(f.run.mock.calls.map(([command]) => command)).toEqual(['status'])
    // Claude --print reads the current CLI account independently of the staged binary.
    // One preclaim check and one final check protect against a switch during preparation.
    expect(f.status).toHaveBeenCalledTimes(3)
    expect(f.resolve).toHaveBeenCalledTimes(3)
    expect(f.print.mock.calls.map(([options]) => options.input)).toEqual(['analysis', 'designer'])
    expect(progress.mock.calls.flat()).toEqual([
      'RUNTIME_STARTING',
      'VERIFYING_ACCOUNT',
      'RUNTIME_REUSED',
      'VERIFYING_ACCOUNT',
    ])
    await f.connection.signOut()
    expect(f.dispose).toHaveBeenCalledOnce()
    await expect(f.bind()).rejects.toThrow('Connect Claude Code')
  })

  it.each(['journeyId', 'targetProjectId', 'model', 'effort'])(
    'does not reuse an image across %s changes',
    async field => {
      const f = scopedFixture()
      await (await f.bind()).run('first', undefined, preferences)
      await f.bind({ ...scope, [field]: 'other' })
      expect(f.dispose).toHaveBeenCalledOnce()
      expect(f.run).toHaveBeenCalledTimes(2)
    },
  )

  it.each(['account', 'executable', 'cancellation', 'preferences', 'terminal', 'interrupted'])(
    'retires an image on %s and never resends',
    async reason => {
      const f = scopedFixture()
      await (await f.bind()).run('first', undefined, preferences)
      const next = await f.bind()
      const controller = new AbortController()
      if (reason === 'account') f.runtime.email = 'other@example.test'
      if (reason === 'executable') f.runtime.digest = 'b'.repeat(64)
      if (reason === 'cancellation') controller.abort()
      if (reason === 'terminal') f.print.mockResolvedValueOnce({ exitCode: 0, output: 'invalid' })
      if (reason === 'interrupted') f.print.mockRejectedValueOnce(new ClaudeCodeJourneyFailure('CHILD_INTERRUPTED'))
      await expect(
        next.run('second', undefined, reason === 'preferences' ? {} : preferences, controller.signal),
      ).rejects.toThrow()
      expect(next.cleanupVerified()).toBe(reason === 'terminal')
      expect(f.dispose).toHaveBeenCalledOnce()
      expect(f.print).toHaveBeenCalledTimes(['terminal', 'interrupted'].includes(reason) ? 2 : 1)
      await f.bind()
      expect(f.run).toHaveBeenCalledTimes(2)
    },
  )

  it('rejects a changed account before claiming another assignment', async () => {
    const f = scopedFixture()
    await (await f.bind()).run('first', undefined, preferences)
    f.runtime.email = 'other@example.test'
    await expect(f.bind()).rejects.toThrow('Connect Claude Code')
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(f.print).toHaveBeenCalledOnce()
  })

  it('retires the image on idle timeout without running another command', async () => {
    vi.useFakeTimers()
    try {
      const f = scopedFixture()
      await (await f.bind()).run('first', undefined, preferences)
      await vi.advanceTimersByTimeAsync(journeyRuntimeIdleMs)
      expect(f.dispose).toHaveBeenCalledOnce()
      expect(f.status).toHaveBeenCalledOnce()
      await f.bind()
      expect(f.run).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('signals structured output once without forwarding JSON or nested messages', () => {
    const progress = vi.fn()
    const stream = createClaudeCodeJourneyStream(progress)
    const start = { type: 'stream_event', event: { type: 'message_start' } }
    const json = {
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'private' } },
    }
    for (const frame of [{ ...json, parent_tool_use_id: 'child' }, start, start, json, json, start])
      stream.push(JSON.stringify(frame) + '\n')
    expect(progress.mock.calls.flat()).toEqual(['TURN_STARTED', 'RESPONSE_STARTED'])
    stream.push(result({ answer: 'private' }, true).output)
    stream.finish()
    expect(progress).toHaveBeenCalledTimes(2)
  })
})

describe('Claude Code Journey sender', () => {
  it('binds an opaque account and returns one JSON object through the verified CLI', async () => {
    const run = vi.fn<ClaudeCodeCli['run']>().mockImplementation(async (command, options) => {
      if (command === 'status') return statusReply('person@example.test')
      options?.reportJourneyProgress?.('RESPONSE_STARTED')
      return {
        exitCode: 0,
        output: JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: '[Journey update]I’m reviewing the brief.[/Journey update]\n{"role":"analysis"}',
        }),
      }
    })
    const connection = createClaudeCodeConnection(async () => ({ executableSha256: image, run }))
    const sender = await createClaudeCodeJourneySender(connection.bindJourney)
    expect(sender.identity).toEqual({
      executableSha256: image,
      accountFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      protocol: 'claude-code-print/v1',
    })
    expect(JSON.stringify(sender.identity)).not.toContain('person@example.test')
    const reportProgress = vi.fn()
    expect(await sender.run('bounded role prompt', undefined, {}, undefined, reportProgress)).toBe(
      '{"role":"analysis"}',
    )
    expect(reportProgress.mock.calls).toEqual([['RUNTIME_STARTING'], ['VERIFYING_ACCOUNT'], ['RESPONSE_STARTED']])
    expect(run.mock.calls.map(([command]) => command)).toEqual(['status', 'status', 'journey'])
    await expect(sender.run('duplicate')).rejects.toThrow('Connect Claude Code')
    expect(run.mock.calls.filter(([command]) => command === 'journey')).toHaveLength(1)
  })

  it('returns plain chat text and forwards only an authorized partial callback', async () => {
    const onText = vi.fn()
    const run = vi.fn<ClaudeCodeCli['run']>().mockImplementation(async (command, options) => {
      if (command === 'status') return statusReply('person@example.test')
      options?.onChatText?.('Hello, ')
      return {
        exitCode: 0,
        output: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hello, world.' }),
      }
    })
    const sender = await createClaudeCodeJourneySender(
      createClaudeCodeConnection(async () => ({ executableSha256: image, run })).bindJourney,
    )
    expect(await sender.run('Chat message', undefined, {}, undefined, undefined, onText)).toBe('Hello, world.')
    expect(onText).toHaveBeenCalledWith('Hello, ')
    expect(run.mock.calls.at(-1)?.[1]).toMatchObject({ onChatText: onText })
  })

  it('passes an exact schema and rejects a changed account reply', async () => {
    let email = 'person@example.test'
    const run = vi
      .fn<ClaudeCodeCli['run']>()
      .mockImplementation(async command =>
        command === 'status' ? statusReply(email) : result({ verdict: 'ready' }, true),
      )
    const connection = createClaudeCodeConnection(async () => ({ executableSha256: image, run }))
    const schema = { type: 'object', properties: { verdict: { type: 'string' } } }
    const sender = await createClaudeCodeJourneySender(connection.bindJourney)
    expect(await sender.run('prompt', schema)).toBe('{"verdict":"ready"}')
    expect(run.mock.calls.at(-1)).toEqual(['journey', { input: 'prompt', journeySchema: schema }])

    const changed = await createClaudeCodeJourneySender(connection.bindJourney)
    email = 'other@example.test'
    await expect(changed.run('prompt', schema)).rejects.toThrow('Connect Claude Code')
    expect(run.mock.calls.filter(([command]) => command === 'journey')).toHaveLength(1)
  })

  it('passes the selected model and effort to the one verified CLI dispatch', async () => {
    const run = vi
      .fn<ClaudeCodeCli['run']>()
      .mockImplementation(async command =>
        command === 'status' ? statusReply('person@example.test') : result({ verdict: 'ready' }),
      )
    const connection = createClaudeCodeConnection(async () => ({ executableSha256: image, run }))
    const sender = await createClaudeCodeJourneySender(connection.bindJourney)
    expect(await sender.run('prompt', undefined, { managedWorkerModel: 'opus', managedWorkerEffort: 'high' })).toBe(
      '{"verdict":"ready"}',
    )
    expect(run.mock.calls.at(-1)).toEqual([
      'journey',
      {
        input: 'prompt',
        journeySchema: undefined,
        journeyModel: 'opus',
        journeyEffort: 'high',
      },
    ])
    expect(run.mock.calls.filter(([command]) => command === 'journey')).toHaveLength(1)
  })

  it('rejects changed image, ineligible account, and sign-out without dispatch', async () => {
    let digest = image
    const run = vi
      .fn<ClaudeCodeCli['run']>()
      .mockImplementation(async command =>
        command === 'status' ? statusReply('person@example.test') : result({ ok: true }),
      )
    const connection = createClaudeCodeConnection(async () => ({ executableSha256: digest, run }))
    const sender = await createClaudeCodeJourneySender(connection.bindJourney)
    digest = 'b'.repeat(64)
    await expect(sender.run('prompt')).rejects.toThrow('Connect Claude Code')
    expect(run.mock.calls.filter(([command]) => command === 'journey')).toHaveLength(0)

    digest = image
    const second = await createClaudeCodeJourneySender(connection.bindJourney)
    await connection.signOut()
    await expect(second.run('prompt')).rejects.toThrow('Connect Claude Code')
    expect(run.mock.calls.filter(([command]) => command === 'journey')).toHaveLength(0)

    const ineligible = createClaudeCodeConnection(async () => ({
      executableSha256: image,
      run: async () => statusReply('person@example.test', false),
    }))
    await expect(createClaudeCodeJourneySender(ineligible.bindJourney)).rejects.toThrow('Connect Claude Code')
  })

  it.each([
    { reply: { exitCode: 1, output: 'private error' }, schema: undefined },
    { reply: { exitCode: 0, output: 'private broken JSON' }, schema: undefined },
    {
      reply: { exitCode: 0, output: JSON.stringify({ type: 'result', subtype: 'error', is_error: true }) },
      schema: undefined,
    },
  ])('treats incomplete or failed CLI output as unknown without raw details', async ({ reply, schema }) => {
    const sender = await createClaudeCodeJourneySender(async () => ({
      dispose: async () => {},
      modelOptions: async () => undefined,
      authorizationFailed: vi.fn(),
      identity: {
        executableSha256: image,
        accountFingerprint: 'b'.repeat(64),
        protocol: 'claude-code-print/v1' as const,
      },
      sessionRevision: 'fixture',
      run: async () => reply,
    }))
    await expect(sender.run('prompt', schema)).rejects.toThrow('Claude Code Journey outcome is unknown.')
  })

  it.each([
    { reply: result(['array']), schema: undefined, expected: '["array"]' },
    { reply: result({ ok: true }), schema: { type: 'object' }, expected: 'null' },
  ])('passes completed but invalid proposals to the owning role validator', async ({ reply, schema, expected }) => {
    const sender = await createClaudeCodeJourneySender(async () => ({
      dispose: async () => {},
      modelOptions: async () => undefined,
      authorizationFailed: vi.fn(),
      identity: { executableSha256: image, accountFingerprint: 'b'.repeat(64), protocol: 'claude-code-print/v1' },
      sessionRevision: 'fixture',
      run: async () => reply,
    }))
    expect(await sender.run('prompt', schema)).toBe(expected)
  })

  it.each([
    { code: 'authentication_error', detail: 'authorization error' },
    { code: 'rate_limit_error', detail: 'rate or capacity limit' },
    { code: 'invalid_request_error', detail: 'invalid request' },
    { code: 'api_error', detail: 'provider API error' },
    { code: 'network_error', detail: 'transport error' },
    { code: 'unexpected_provider_code', detail: 'unclassified error' },
  ])('reports only allowlisted terminal failure categories for $code', async ({ code, detail }) => {
    const privateMessage = 'private account and request details'
    const sender = await createClaudeCodeJourneySender(async () => ({
      dispose: async () => {},
      modelOptions: async () => undefined,
      authorizationFailed: vi.fn(),
      identity: { executableSha256: image, accountFingerprint: 'b'.repeat(64), protocol: 'claude-code-print/v1' },
      sessionRevision: 'fixture',
      run: async () => ({
        exitCode: 1,
        output: JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          error: { code, message: privateMessage },
          result: privateMessage,
        }),
      }),
    }))
    let failure: unknown
    try {
      await sender.run('prompt')
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(ClaudeCodeJourneyFailure)
    const classified = classifyClaudeCodeJourneyFailure(failure)
    expect(classified).toContain(detail)
    expect(classified).not.toContain(privateMessage)
    expect((failure as Error).message).not.toContain(privateMessage)
  })

  it.each([
    { outer: 'future_cli_code', nested: 'authentication_error', expected: 'TERMINAL_AUTHORIZATION' },
    { outer: 'rate_limit_error', nested: 'authentication_error', expected: 'TERMINAL_RATE_LIMIT' },
  ])('uses the first recognized structured terminal code', async ({ outer, nested, expected }) => {
    const sender = await createClaudeCodeJourneySender(async () => ({
      dispose: async () => {},
      modelOptions: async () => undefined,
      authorizationFailed: vi.fn(),
      identity: { executableSha256: image, accountFingerprint: 'b'.repeat(64), protocol: 'claude-code-print/v1' },
      sessionRevision: 'fixture',
      run: async () => ({
        exitCode: 1,
        output: JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: true,
          error_code: outer,
          error: { code: nested, message: 'private account detail' },
        }),
      }),
    }))
    await expect(sender.run('prompt')).rejects.toMatchObject({ reason: expected })
  })

  it.each(['', 'Failed to authenticate. '])('reports a recognized CLI status prefix %j safely', async prefix => {
    const sender = await createClaudeCodeJourneySender(async () => ({
      dispose: async () => {},
      modelOptions: async () => undefined,
      authorizationFailed: vi.fn(),
      identity: { executableSha256: image, accountFingerprint: 'b'.repeat(64), protocol: 'claude-code-print/v1' },
      sessionRevision: 'fixture',
      run: async () => ({
        exitCode: 1,
        output: JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          result: `${prefix}API Error: 401 private account details`,
        }),
      }),
    }))
    const failure = await sender.run('prompt').catch((error: unknown) => error)
    expect(classifyClaudeCodeJourneyFailure(failure)).toContain('authorization error')
    expect(classifyClaudeCodeJourneyFailure(failure)).not.toContain('private account details')
  })

  it('classifies a nested CLI status and keeps unknown terminal diagnostics finite', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.stubEnv('APPRAISE_CLAUDE_TERMINAL_DIAGNOSTICS', '1')
    const reply = (error: unknown) =>
      createClaudeCodeJourneySender(async () => ({
        dispose: async () => {},
        modelOptions: async () => undefined,
        authorizationFailed: vi.fn(),
        identity: { executableSha256: image, accountFingerprint: 'b'.repeat(64), protocol: 'claude-code-print/v1' },
        sessionRevision: 'fixture',
        run: async () => ({
          exitCode: 1,
          output: JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, error }),
        }),
      }))
    try {
      await expect((await reply({ message: 'API Error: 401 private token' })).run('prompt')).rejects.toMatchObject({
        reason: 'TERMINAL_AUTHORIZATION',
      })
      await expect((await reply({ message: 'sensitive unknown error' })).run('prompt')).rejects.toMatchObject({
        reason: 'TERMINAL_UNCLASSIFIED',
      })
      expect(JSON.stringify(info.mock.calls)).not.toContain('sensitive unknown error')
      expect(JSON.stringify(info.mock.calls)).not.toContain('private token')
      expect(info.mock.calls.some(call => call[0] === '[claude terminal shape]' && call[1].errorObject === true)).toBe(
        true,
      )
    } finally {
      vi.unstubAllEnvs()
      info.mockRestore()
    }
  })

  it('treats a CLI login instruction inside an error result as a reconnect request', async () => {
    const connection = createClaudeCodeConnection(async () => ({
      executableSha256: image,
      run: async command =>
        command === 'status'
          ? statusReply('person@example.test')
          : {
              exitCode: 0,
              output: JSON.stringify({
                type: 'result',
                subtype: 'success',
                is_error: true,
                result: 'Not logged in. Please run /login. Private account detail',
              }),
            },
    }))
    const sender = await createClaudeCodeJourneySender(connection.bindJourney)
    await expect(sender.run('hello', undefined, {}, undefined, undefined, vi.fn())).rejects.toMatchObject({
      reason: 'TERMINAL_AUTHORIZATION',
    })
    expect(await connection.status()).toMatchObject({
      state: 'failed',
      message: expect.stringContaining('renew access'),
    })
  })

  it('reports failed token renewal even when CLI account status remains signed in', async () => {
    const connection = createClaudeCodeConnection(async () => ({
      executableSha256: image,
      run: async command =>
        command === 'status'
          ? statusReply('person@example.test')
          : {
              exitCode: 1,
              output: JSON.stringify({
                type: 'result',
                subtype: 'success',
                is_error: true,
                result: 'Failed to refresh OAuth token: private details',
              }),
            },
    }))
    const sender = await createClaudeCodeJourneySender(connection.bindJourney)
    await expect(sender.run('hello', undefined, {}, undefined, undefined, vi.fn())).rejects.toMatchObject({
      reason: 'TERMINAL_AUTHORIZATION',
    })
    expect(await connection.status()).toMatchObject({
      state: 'failed',
      message: expect.stringContaining('renew access'),
    })
  })

  it.each(['0', '1'])(
    'limits optional Claude Chat diagnostics to a bounded category with timing flag %s',
    async flag => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {})
      vi.stubEnv('APPRAISE_CHAT_TIMINGS', flag)
      try {
        const connection = createClaudeCodeConnection(async () => ({
          executableSha256: image,
          run: async command =>
            command === 'status' ? statusReply('private@example.test') : { exitCode: 1, output: 'sensitive payload' },
        }))
        const sender = await createClaudeCodeJourneySender(connection.bindJourney)
        await expect(sender.run('private prompt', undefined, {}, undefined, undefined, vi.fn())).rejects.toThrow()
        const entries = info.mock.calls.filter(([key]) => key === '[claude chat outcome]')
        expect(entries).toHaveLength(flag === '1' ? 1 : 0)
        if (flag === '1')
          expect(entries[0][1]).toEqual({
            stage: expect.any(String),
            reason: expect.stringMatching(/^[A-Z_]+$/),
            elapsedMs: expect.any(Number),
          })
        expect(JSON.stringify(entries)).not.toMatch(/sensitive|private|example.test/)
      } finally {
        vi.unstubAllEnvs()
        info.mockRestore()
      }
    },
  )

  it('uses one fixed generic detail for unexpected errors', () => {
    expect(classifyClaudeCodeJourneyFailure(new Error('private CLI stderr'))).toBe(
      'Claude Code sender did not complete; the original outcome may be unknown.',
    )
  })
})
