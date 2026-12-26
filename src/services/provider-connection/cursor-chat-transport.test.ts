import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import type { CursorCli } from './cursor-cli'
import { createCursorChatTransport } from './cursor-chat-transport'
import { createCursorConnection } from './cursor-connection-service'

function fixture(rejectSpare = false, holdFast?: Promise<void>) {
  const children: ChildProcessWithoutNullStreams[] = []
  const sessions: string[] = []
  const prompts: string[] = []
  const promptSessions: string[] = []
  const selectedModels: Array<{ sessionId: string; modelId: string }> = []
  const closed = vi.fn()
  let account = 123
  const auth = vi.fn(async () => ({
    exitCode: 0,
    output: JSON.stringify({
      status: 'authenticated',
      isAuthenticated: true,
      hasAccessToken: true,
      hasRefreshToken: true,
      userInfo: { userId: account },
    }),
  }))
  const cli: CursorCli = {
    bundleSha256: 'a'.repeat(64),
    auth,
    async lookup(interact, signal) {
      const stdout = new PassThrough()
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout,
        stderr: new PassThrough(),
      }) as unknown as ChildProcessWithoutNullStreams
      children.push(child)
      let session = 0
      const end = () => {
        stdout.end()
        child.emit('close')
      }
      signal.addEventListener('abort', end, { once: true })
      child.stdin.on('data', data => {
        const { id, method, params } = JSON.parse(data.toString())
        const send = (value: object) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
        if (method === 'initialize') send({ id, result: { protocolVersion: 1 } })
        if (method === 'session/new' && rejectSpare && session === 1) {
          send({ id, error: { code: -32000 } })
          return
        }
        if (method === 'session/new') sessions.push(String(session + 1))
        if (method === 'session/new')
          send({
            id,
            result: {
              sessionId: String(++session),
              modes: { currentModeId: 'ask', availableModes: [] },
              models: {
                availableModels: [
                  { modelId: 'auto', name: 'Auto' },
                  { modelId: 'fast', name: 'Fast' },
                ],
                currentModelId: 'auto',
              },
            },
          })
        if (method === 'session/set_mode') send({ id, result: {} })
        if (method === 'session/prompt') {
          promptSessions.push(params.sessionId)
          const journey = params.prompt[0].text.includes('fixture-task-')
          const text = journey
            ? params.prompt[0].text.match(/fixture-task-(\w+)/)[1]
            : params.prompt[0].text.split('\n').at(-1)
          prompts.push(text)
          if (text === 'hang') return
          if (text === 'broken') return end()
          send({
            method: 'session/update',
            params: {
              sessionId: text === 'stale' ? '1' : params.sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: journey ? '{}' : 'ok' } },
            },
          })
          send({ id, result: { stopReason: 'end_turn' } })
        }
        if (method === 'session/set_model') {
          selectedModels.push({ sessionId: params.sessionId, modelId: params.modelId })
          if (holdFast && params.modelId === 'fast') {
            void holdFast.then(() => send({ id, result: {} }))
            return
          }
          send({ id, result: {} })
        }
      })
      try {
        return await interact(child, '/tmp')
      } finally {
        closed()
      }
    },
  }
  return {
    cli,
    children,
    closed,
    prompts,
    promptSessions,
    selectedModels,
    sessions,
    auth,
    switchAccount() {
      account++
    },
  }
}
const input = (prompt: string) => ({ prompt, model: 'auto', onChatText: vi.fn() })
afterEach(() => {
  vi.useRealTimers()
})

it('reuses the process across bindings, rechecks the account and refuses a changed identity before writing', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  const send = async (project: string) => {
    const sender = await connection.bindJourney({ project, model: 'auto' })
    return sender.run('hello', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
  }
  await send('one')
  await send('one')
  expect(f.children).toHaveLength(1)
  expect(f.auth).toHaveBeenCalledTimes(3)
  await send('two')
  expect(f.children).toHaveLength(2)
  expect(f.closed).toHaveBeenCalledOnce()
  f.switchAccount()
  await expect(send('two')).rejects.toThrow('Connect Grok Build')
  expect(f.prompts).toHaveLength(3)
  expect(f.closed).toHaveBeenCalledTimes(2)
})

it('retires stale frames, interrupted sends and dead idle children without replay', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const send = (prompt: string, signal = new AbortController().signal) => pool.send(f.cli, 'one', signal, input(prompt))
  await send('first')
  await expect(send('stale')).rejects.toThrow('different session')
  await expect(send('broken')).rejects.toThrow()
  await send('new')
  f.children.at(-1)!.stdout.destroy()
  await send('another')
  expect(f.children).toHaveLength(4)
  const abort = new AbortController()
  const waiting = send('hang', abort.signal)
  await vi.waitFor(() => expect(f.prompts).toContain('hang'))
  const stopped = expect(waiting).rejects.toThrow()
  abort.abort()
  await stopped
  expect(f.prompts).toEqual(['first', 'stale', 'broken', 'new', 'another', 'hang'])
  expect(f.closed).toHaveBeenCalledTimes(4)
})

it('keeps parallel turns separate and allows more than twelve prompts in a live tab', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = fixture()
  const pool = createCursorChatTransport()
  const send = () => pool.send(f.cli, 'one', new AbortController().signal, input('hello'))
  await Promise.all([send(), send()])
  expect(f.children).toHaveLength(2)
  expect(f.closed).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(120001)
  expect(f.closed).toHaveBeenCalledTimes(2)
  await pool.presence('one', 'open')
  for (let i = 0; i < 14; i++) {
    await send()
    await vi.advanceTimersByTimeAsync(30_000)
    await pool.presence('one', 'open')
  }
  expect(f.closed).toHaveBeenCalledTimes(2)
  await pool.presence('one', 'close')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.children).toHaveLength(3)
  expect(f.closed).toHaveBeenCalledTimes(3)
})

it('hands the discovery process to the verified first chat exactly once and keeps the subsequent scope', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  try {
    const sender = await connection.bindJourney({ project: 'one', model: 'auto' })
    await Promise.all([sender.modelOptions(), connection.modelOptions()])
    expect(f.children).toHaveLength(1)
    expect(f.prompts).toEqual([])
    await sender.run('first', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
    expect(f.children).toHaveLength(1)
    const other = await connection.bindJourney({ project: 'two', model: 'auto' })
    await other.run('second', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
    expect(f.children).toHaveLength(2)
    expect(f.prompts).toEqual(['first', 'second'])
    await connection.signOut()
    expect(f.closed).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllEnvs()
  }
})

it('expires unclaimed discovery and discards incompatible discovery before a prompt', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.discover(f.cli, 'identity-1', signal)
  await vi.advanceTimersByTimeAsync(20001)
  expect(f.closed).toHaveBeenCalledOnce()
  await pool.discover(f.cli, 'identity-1', signal)
  await pool.send(f.cli, 'project', signal, input('hello'), 'identity-2')
  expect(f.children).toHaveLength(3)
  expect(f.closed).toHaveBeenCalledTimes(2)
  await pool.clear()
})

it('retains discovery across tabs, handles a reopened tab and expires missing pulses', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = fixture()
  const pool = createCursorChatTransport()
  await pool.presence('a', 'open')
  await pool.discover(f.cli, 'id', new AbortController().signal)
  await vi.advanceTimersByTimeAsync(50_000)
  await pool.presence('b', 'open')
  await pool.presence('a', 'close')
  await vi.advanceTimersByTimeAsync(65_000)
  expect(pool.reusable('id')).toBe(true)
  await pool.presence('b', 'close')
  await vi.advanceTimersByTimeAsync(59_999)
  expect(pool.reusable('id')).toBe(true)
  await pool.presence('c', 'open')
  await vi.advanceTimersByTimeAsync(90_001)
  expect(f.closed).toHaveBeenCalledOnce()
  expect(pool.reusable('id')).toBe(false)
  expect(f.prompts).toEqual([])
})

it('prepares a discovered session when the browser arrives after discovery', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.discover(f.cli, 'account', signal)
  expect(f.sessions).toEqual(['1'])
  await pool.presence('late-tab', 'open')
  await vi.waitFor(() => expect(f.sessions).toEqual(['1', '2']))
  expect(f.prompts).toEqual([])
  await pool.send(f.cli, 'project', signal, input('hello'), 'account')
  expect(f.children).toHaveLength(1)
  expect(f.promptSessions).toEqual(['2'])
  await pool.clear()
})

it('prepares a selected pair without prompts, then uses each session once', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  try {
    await connection.presence('tab', 'open')
    expect(await connection.prepareChatModels('one', 'auto', 'fast')).toBe(true)
    expect(f.children).toHaveLength(2)
    expect(f.sessions).toEqual(['1', '2', '1'])
    expect(f.prompts).toEqual([])
    const fast = await connection.bindJourney({ project: 'one', model: 'fast', secondaryModel: 'auto' })
    await fast.run('first', undefined, { managedWorkerModel: 'fast' }, undefined, undefined, vi.fn())
    const auto = await connection.bindJourney({ project: 'one', model: 'auto', secondaryModel: 'fast' })
    await auto.run('second', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
    expect(f.children).toHaveLength(2)
    expect(f.promptSessions).toEqual(['1', '2'])
    expect(f.prompts).toEqual(['first', 'second'])
    expect(await connection.prepareChatModels('one', 'missing', 'auto')).toBe(false)
    expect(f.prompts).toEqual(['first', 'second'])
  } finally {
    await connection.signOut()
    vi.unstubAllEnvs()
  }
})

it('creates a new empty session after a long idle before writing a prompt', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.presence('tab', 'open')
  await pool.send(f.cli, 'project', signal, input('first'), 'account')
  expect(f.sessions).toEqual(['1', '2'])
  await vi.advanceTimersByTimeAsync(31_000)
  await pool.presence('tab', 'open')
  await pool.send(f.cli, 'project', signal, input('second'), 'account')
  expect(f.children).toHaveLength(1)
  expect(f.promptSessions).toEqual(['1', '3'])
  expect(f.prompts).toEqual(['first', 'second'])
  await pool.clear()
})

it('upgrades an idle single model transport when the same project selects a pair', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  try {
    await connection.presence('tab', 'open')
    const sender = await connection.bindJourney({ project: 'one', model: 'auto' })
    await sender.run('first', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
    expect(f.children).toHaveLength(1)
    expect(await connection.prepareChatModels('one', 'auto', 'fast')).toBe(true)
    expect(f.children).toHaveLength(2)
    expect(f.prompts).toEqual(['first'])
    const routed = await connection.bindJourney({ project: 'one', model: 'fast', secondaryModel: 'auto' })
    await routed.run('second', undefined, { managedWorkerModel: 'fast' }, undefined, undefined, vi.fn())
    expect(f.children).toHaveLength(2)
    expect(f.prompts).toEqual(['first', 'second'])
  } finally {
    await connection.signOut()
    vi.unstubAllEnvs()
  }
})

it('lets a send claim a transport while model preparation is pending', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.discover(f.cli, 'account', signal)
  const warm = pool.prewarm(f.cli, 'pair', 'account', ['auto', 'fast'], signal)
  const sent = pool.send(f.cli, 'pair', signal, { ...input('hello'), secondaryModel: 'fast' }, 'account')
  expect(await warm).toBe(true)
  expect(await sent).toBe('ok')
  expect(f.children).toHaveLength(2)
  expect(f.prompts).toEqual(['hello'])
  await pool.clear()
})

it('keeps a prewarmed project from being claimed as generic by another project', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  try {
    await connection.presence('tab', 'open')
    expect(await connection.prepareChatModels('one', 'auto', 'fast')).toBe(true)
    expect(await connection.prepareChatModels('two', 'auto', 'fast')).toBe(false)
    expect(f.children).toHaveLength(2)
    const sender = await connection.bindJourney({ project: 'two', model: 'auto', secondaryModel: 'fast' })
    await sender.run('other', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
    expect(f.children).toHaveLength(4)
    expect(f.prompts).toEqual(['other'])
  } finally {
    await connection.signOut()
    vi.unstubAllEnvs()
  }
})

it('drops unused prepared models when routing selection changes', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.presence('tab', 'open')
  await pool.send(f.cli, 'pair', signal, { ...input('first'), secondaryModel: 'fast' }, 'account')
  await vi.waitFor(() => expect(f.sessions).toEqual(['1', '2', '1']))
  expect(await pool.prewarm(f.cli, 'pair', 'account', ['auto'], signal)).toBe(true)
  await pool.send(f.cli, 'pair', signal, { ...input('second'), model: 'fast' }, 'account')
  expect(f.promptSessions).toEqual(['1', '3'])
  await pool.clear()
})

it('rotates at two hours, retains a healthy session on resume, and replaces after expiry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  await connection.presence('a', 'open')
  expect(f.children).toHaveLength(0)
  const send = async () => {
    const sender = await connection.bindJourney({ project: 'one', model: 'auto' })
    await sender.run('hello', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
  }
  await send()
  for (let i = 0; i < 120; i++) {
    await vi.advanceTimersByTimeAsync(60_000)
    await connection.presence('a', 'open')
  }
  expect(f.children).toHaveLength(2)
  expect(f.prompts).toEqual(['hello'])
  await send()
  expect(f.children).toHaveLength(2)
  await connection.presence('a', 'resume')
  await connection.presence('b', 'resume')
  expect(f.children).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(120_000)
  await connection.presence('a', 'resume')
  expect(f.children).toHaveLength(3)
  expect(f.prompts).toEqual(['hello', 'hello'])
  await connection.signOut()
  await vi.advanceTimersByTimeAsync(100_000)
  await connection.presence('a', 'resume')
  expect(f.children).toHaveLength(3)
  expect(f.closed).toHaveBeenCalledTimes(3)
})

it('refreshes the catalogue on the same identity without unbinding the project', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.send(f.cli, 'one', signal, input('first'), 'identity')
  await pool.discover(f.cli, 'identity', signal)
  expect(f.children).toHaveLength(1)
  expect(pool.reusable('one')).toBe(true)
  await pool.send(f.cli, 'two', signal, input('second'), 'identity')
  expect(f.children).toHaveLength(2)
  await pool.clear()
})

it('prepares one empty session before each following warm send, without an extra prompt', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  await pool.presence('tab', 'open')
  const send = (prompt: string) => pool.send(f.cli, 'scope', new AbortController().signal, input(prompt))
  await send('first')
  expect(f.sessions).toEqual(['1', '2'])
  expect(f.prompts).toEqual(['first'])
  await send('second')
  expect(f.sessions).toEqual(['1', '2', '3'])
  expect(f.prompts).toEqual(['first', 'second'])
  await pool.clear()
})

it('keeps one prepared session for each selected model on independent project-bound transports', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  const send = async (project: string, model: 'auto' | 'fast', other: 'auto' | 'fast') => {
    const sender = await connection.bindJourney({ project, model, secondaryModel: other })
    return sender.run('hello', undefined, { managedWorkerModel: model }, undefined, undefined, vi.fn())
  }
  await send('one', 'auto', 'fast')
  await vi.waitFor(() => expect(f.sessions).toEqual(['1', '2', '1']))
  await send('one', 'fast', 'auto')
  expect(f.children).toHaveLength(2)
  expect(f.sessions).toEqual(['1', '2', '1', '2'])
  await send('one', 'auto', 'fast')
  expect(f.children).toHaveLength(2)
  expect(f.prompts).toEqual(['hello', 'hello', 'hello'])
  expect(f.promptSessions).toEqual(['1', '1', '2'])
  expect(f.selectedModels).toEqual([
    { sessionId: '1', modelId: 'fast' },
    { sessionId: '2', modelId: 'fast' },
  ])
  await send('two', 'fast', 'auto')
  expect(f.children).toHaveLength(4)
  await connection.signOut()
  expect(f.closed).toHaveBeenCalledTimes(4)
})

it('refreshes a paired transport catalogue without preparing a third generic session', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  await pool.presence('tab', 'open')
  await pool.send(f.cli, 'pair', signal, { ...input('first'), secondaryModel: 'fast' }, 'identity')
  await vi.waitFor(() => expect(f.sessions).toEqual(['1', '2', '1']))
  await pool.discover(f.cli, 'identity', signal)
  expect(f.children).toHaveLength(2)
  expect(f.sessions).toEqual(['1', '2', '1', '3'])
  await pool.send(f.cli, 'pair', signal, { ...input('second'), model: 'fast', secondaryModel: 'auto' }, 'identity')
  expect(f.promptSessions).toEqual(['1', '1'])
  await pool.clear()
})

it('prepares the next empty session during the no-tab grace period', async () => {
  const f = fixture()
  const pool = createCursorChatTransport()
  const send = (prompt: string) => pool.send(f.cli, 'scope', new AbortController().signal, input(prompt))
  await send('first')
  await vi.waitFor(() => expect(f.sessions).toEqual(['1', '2']))
  expect(f.prompts).toEqual(['first'])
  await send('second')
  expect(f.children).toHaveLength(1)
  expect(f.sessions).toEqual(['1', '2', '3'])
  expect(f.prompts).toEqual(['first', 'second'])
  await pool.clear()
})

it('does not relaunch a failed empty session on heartbeat or replay the completed prompt', async () => {
  const f = fixture(true)
  const connection = createCursorConnection(async () => f.cli)
  await connection.presence('tab', 'open')
  const sender = await connection.bindJourney({ project: 'one', model: 'auto' })
  await sender.run('one', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn())
  await vi.waitFor(() => expect(f.closed).toHaveBeenCalledOnce())
  await connection.presence('tab', 'open')
  await connection.presence('tab', 'open')
  expect(f.children).toHaveLength(1)
  expect(f.prompts).toEqual(['one'])
})

it('uses discovery identity only to prepare Chat and refuses a changed account before sending', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  try {
    await connection.modelOptions()
    const sender = await connection.bindJourney({ project: 'one', model: 'auto' })
    expect(f.auth).toHaveBeenCalledOnce()
    f.switchAccount()
    await expect(
      sender.run('one', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn()),
    ).rejects.toThrow('Connect Grok Build')
    expect(f.auth).toHaveBeenCalledTimes(2)
    expect(f.prompts).toEqual([])
  } finally {
    vi.unstubAllEnvs()
  }
})

it('sends the primary while the other process is stalled selecting its model', async () => {
  const gate = Promise.withResolvers<void>()
  const f = fixture(false, gate.promise)
  const pool = createCursorChatTransport()
  const signal = new AbortController().signal
  const warm = pool.prewarm(f.cli, 'pair', 'identity', ['auto', 'fast'], signal)
  try {
    await vi.waitFor(() => expect(f.selectedModels).toHaveLength(1))
    const sent = pool.send(f.cli, 'pair', signal, { ...input('foreground'), secondaryModel: 'fast' }, 'identity')
    await vi.waitFor(() => expect(f.prompts).toEqual(['foreground']))
    expect(await sent).toBe('ok')
    expect(f.children).toHaveLength(2)
  } finally {
    gate.resolve()
    await warm
    await pool.clear()
  }
  expect(f.closed).toHaveBeenCalledTimes(2)
})

function journeyFixture() {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  const bind = (role = 'SCOUT', journeyId = 'one', model = 'auto', targetProjectId = 'project') =>
    connection.bindJourney(undefined, role, { targetProjectId, journeyId, model })
  return { ...f, connection, bind }
}

it('keeps one authenticated process across roles with fresh sessions and one live status check on each warm handoff', async () => {
  const f = journeyFixture()
  for (const [index, role] of ['SCOUT', 'RESOURCE_EXPLORER', 'TEST_SCENARIO_DESIGNER'].entries()) {
    const sender = await f.bind(role)
    const progress = vi.fn()
    expect(await sender.run('fixture-task-valid', {}, { managedWorkerModel: 'auto' }, undefined, progress)).toBe('{}')
    expect(sender.cleanupVerified()).toBe(false)
    expect(progress.mock.calls.map(([event]) => event)).toEqual([
      ...(index ? ['RUNTIME_REUSED'] : ['VERIFYING_ACCOUNT', 'RUNTIME_STARTING']),
      'REQUEST_SENT',
      'RESPONSE_STARTED',
    ])
    await expect(sender.run('fixture-task-again')).rejects.toThrow()
  }
  expect(f.auth).toHaveBeenCalledTimes(4)
  expect(f.children).toHaveLength(1)
  expect(f.promptSessions).toEqual(['1', '2', '3'])
  f.switchAccount()
  await expect(f.bind()).rejects.toThrow('Connect Grok Build')
  expect(f.closed).toHaveBeenCalledOnce()
  expect(f.prompts).toHaveLength(3)
})

it('isolates Journey, project and model and retires on sign out', async () => {
  const f = journeyFixture()
  for (const [journey, model, project] of [
    ['one', 'auto', 'a'],
    ['two', 'auto', 'a'],
    ['two', 'auto', 'b'],
    ['two', 'fast', 'b'],
  ]) {
    await (await f.bind('SCOUT', journey, model, project)).run('fixture-task-ok', {}, { managedWorkerModel: model })
  }
  expect(f.children).toHaveLength(4)
  expect(f.closed).toHaveBeenCalledTimes(3)
  await f.connection.signOut()
  expect(f.closed).toHaveBeenCalledTimes(4)
})
it('expires an idle Journey without sending another prompt', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const f = journeyFixture()
  await (await f.bind()).run('fixture-task-ok', {}, { managedWorkerModel: 'auto' })
  await vi.advanceTimersByTimeAsync(180001)
  expect(f.closed).toHaveBeenCalledOnce()
  expect(f.prompts).toHaveLength(1)
})
it.each(['stale', 'hang'])('closes a failed Journey session on %s without resending', async fault => {
  const f = journeyFixture()
  await (await f.bind()).run('fixture-task-ok', {}, { managedWorkerModel: 'auto' })
  const sender = await f.bind()
  const controller = new AbortController()
  const reply = sender.run('fixture-task-' + fault, {}, { managedWorkerModel: 'auto' }, controller.signal)
  const rejected = expect(reply).rejects.toThrow()
  if (fault === 'hang') {
    await vi.waitFor(() => expect(f.prompts).toHaveLength(2))
    controller.abort()
  }
  await rejected
  expect(sender.cleanupVerified()).toBe(true)
  expect(f.closed).toHaveBeenCalledOnce()
  expect(f.prompts).toEqual(['ok', fault])
})

it('fences a disconnected account during Journey session setup before writing the prompt', async () => {
  const hold = Promise.withResolvers<void>()
  const f = fixture(false, hold.promise)
  const connection = createCursorConnection(async () => f.cli)
  const sender = await connection.bindJourney(undefined, 'SCOUT', {
    journeyId: 'one',
    targetProjectId: 'project',
    model: 'fast',
  })
  const reply = sender.run('fixture-task-never', {}, { managedWorkerModel: 'fast' })
  const rejected = expect(reply).rejects.toThrow()
  await vi.waitFor(() => expect(f.selectedModels).toHaveLength(1))
  f.auth.mockResolvedValueOnce({ exitCode: 1, output: '' })
  await connection.status()
  hold.resolve()
  await rejected
  expect(f.prompts).toHaveLength(0)
  expect(f.closed).toHaveBeenCalledOnce()
})

it('continues a Journey role session on its warm process and separates other Journeys', async () => {
  const f = journeyFixture()
  const first = await f.bind('REQUIREMENT_ANALYZER', 'one')
  await first.run('fixture-task-first', {}, { managedWorkerModel: 'auto' }, undefined, undefined, undefined, {
    key: 'journey-one',
    turn: 'attempt-one',
  })
  const second = await f.bind('REQUIREMENT_ANALYZER', 'one')
  await second.run('fixture-task-second', {}, { managedWorkerModel: 'auto' }, undefined, undefined, undefined, {
    key: 'journey-one',
    previousTurn: 'attempt-one',
    turn: 'attempt-two',
  })
  expect(f.children).toHaveLength(1)
  expect(f.promptSessions).toEqual(['1', '1'])
  const nextRole = await f.bind('TEST_SCENARIO_DESIGNER', 'one')
  await nextRole.run('fixture-task-third', {}, { managedWorkerModel: 'auto' }, undefined, undefined, undefined, {
    key: 'journey-one',
    previousTurn: 'attempt-two',
    turn: 'attempt-three',
  })
  expect(f.promptSessions).toEqual(['1', '1', '2'])
  const other = await f.bind('REQUIREMENT_ANALYZER', 'other')
  await other.run('fixture-task-other', {}, { managedWorkerModel: 'auto' }, undefined, undefined, undefined, {
    key: 'journey-other',
    turn: 'other-one',
  })
  expect(f.children).toHaveLength(2)
  expect(f.promptSessions).toEqual(['1', '1', '2', '1'])
})

it('continues Chat in its conversation and rebuilds after a missing confirmed turn', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  const send = async (key: string, previousTurn: string | undefined, turn: string) => {
    const sender = await connection.bindJourney({ project: 'project', model: 'auto' })
    return sender.run('message-' + turn, undefined, { managedWorkerModel: 'auto' }, undefined, undefined, () => {}, {
      key,
      previousTurn,
      turn,
      continuationPrompt: 'current-' + turn,
    })
  }
  await send('chat-one', undefined, 'one')
  await send('chat-one', 'one', 'two')
  await send('chat-one', 'missing', 'three')
  expect(f.promptSessions).toEqual(['1', '1', '2'])
})

it('opens the first Chat session during the account check and sends the prompt only after it', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  const sender = await connection.bindJourney({ project: 'one', model: 'fast' })
  const account = await f.auth()
  const check = Promise.withResolvers<typeof account>()
  f.auth.mockReturnValueOnce(check.promise)
  const sent = sender.run('first', undefined, { managedWorkerModel: 'fast' }, undefined, undefined, vi.fn())
  await vi.waitFor(() => expect(f.selectedModels).toHaveLength(1))
  expect(f.prompts).toEqual([])
  check.resolve(account)
  await expect(sent).resolves.toBe('ok')
  expect(f.children).toHaveLength(1)
  expect(f.prompts).toEqual(['first'])
  await connection.signOut()
})

it('retires a first Chat session when the account changed during its check', async () => {
  const f = fixture()
  const connection = createCursorConnection(async () => f.cli)
  const sender = await connection.bindJourney({ project: 'one', model: 'auto' })
  f.switchAccount()
  await expect(
    sender.run('first', undefined, { managedWorkerModel: 'auto' }, undefined, undefined, vi.fn()),
  ).rejects.toThrow('Connect Grok Build')
  expect(f.prompts).toEqual([])
  expect(f.closed).toHaveBeenCalledTimes(f.children.length)
})
