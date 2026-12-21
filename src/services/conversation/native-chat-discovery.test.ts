import { expect, it, vi } from 'vitest'

import { nativeChatReplyProvider } from '@/lib/conversation/reply-selection'
import type { ProjectChatTools } from './project-chat-tools'

const fixture = vi.hoisted(() => ({
  bind: vi.fn(),
  claudeBind: vi.fn(),
  execute: vi.fn(),
}))
vi.mock('@/services/coordinator/app-managed-provider-sender', () => ({
  managedJourneyProviderEnabled: () => true,
}))
vi.mock('@/services/provider-connection/cursor-connection-service', () => ({
  bindCursorJourney: fixture.bind,
  getCursorModelOptions: async () => [{ value: 'model', label: 'Model' }],
}))
vi.mock('@/services/provider-connection/claude-code-journey-sender', async original => ({
  ...(await original<typeof import('@/services/provider-connection/claude-code-journey-sender')>()),
  bindClaudeCodeChatSender: fixture.claudeBind,
}))
vi.mock('./project-chat-tools', () => ({
  bindProjectChatTools: () =>
    ({
      execute: fixture.execute,
      capabilities: [{ name: 'read_saved_report_summary', kind: 'read', output: 'local only' }],
      definitions: [
        {
          type: 'function',
          name: 'read_saved_report_summary',
          description: 'Read a saved report.',
          parameters: { type: 'object', properties: { reportId: { type: 'string' } }, required: ['reportId'] },
          strict: true,
        },
      ],
    }) as unknown as ProjectChatTools,
}))
vi.mock('./chat-command-evidence', () => ({
  prepareCommandEvidence: async () => undefined,
}))

import { bindNativeChatReply } from './native-chat-reply-provider'
import { chatTurnPolicy } from './chat-turn-policy'

function binding(identity = 'same') {
  let consumed = false
  const run = vi.fn(async (prompt: string) => {
    if (!prompt) throw new Error('Missing prompt')
    if (consumed) throw new Error('Sender was reused')
    consumed = true
    return fixture.bind.mock.calls.length === 1
      ? 'APPRAISE_DISCOVER:reports'
      : 'APPRAISE_TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}'
  })
  return {
    identity: { accountFingerprint: identity, sdkVersion: '1.6.1', billingMode: 'browser', protocol: 'cursor-sdk/v1' },
    modelOptions: async () => [{ value: 'model' }],
    run,
  }
}

it.each(nativeChatReplyProvider.options)(
  'passes a scoped %s continuation prompt while preserving full history for a fresh session',
  async provider => {
    const bind = provider === 'CURSOR' ? fixture.bind : fixture.claudeBind
    bind.mockReset()
    const run = vi
      .fn<
        (
          ...args: [string, unknown, unknown, unknown, unknown, unknown, { continuationPrompt: string }]
        ) => Promise<string>
      >()
      .mockResolvedValue('Check a known title')
    bind.mockResolvedValueOnce({
      identity:
        provider === 'CLAUDE_CODE'
          ? { accountFingerprint: 'account', executableSha256: 'a'.repeat(64), protocol: 'claude-code-print/v1' }
          : { accountFingerprint: 'account', sdkVersion: '1.6.1', billingMode: 'browser', protocol: 'cursor-sdk/v1' },
      modelOptions: async () => [{ value: 'sonnet' }],
      run,
    })
    const selection = { provider, model: 'sonnet' }
    await chatTurnPolicy.run(
      {
        project: 'project-1',
        conversation: 'conversation-1',
        selection,
        history: [
          { role: 'user', content: 'Test Blogen search' },
          { role: 'assistant', content: 'Check the search box' },
        ],
        session: { key: 'private-session-key', previousTurn: 'prior-reply', turn: 'new-reply' },
      },
      async () => {
        const ask = await bindNativeChatReply(provider, 'sonnet', undefined, 'project-1')
        expect(await ask('Continue', new AbortController().signal)).toMatchObject({ status: 'completed' })
      },
    )
    const [prompt, , , , , , continuity] = run.mock.calls[0]!
    expect(prompt).toContain('Test Blogen search')
    expect(continuity).toMatchObject({
      key: 'private-session-key',
      previousTurn: 'prior-reply',
      turn: 'new-reply',
    })
    expect(continuity.continuationPrompt).toContain('User message: "Continue"')
    expect(continuity.continuationPrompt).not.toContain('Test Blogen search')
  },
)

it('rebinds a single-use native sender for discovered tools and keeps the result local', async () => {
  fixture.bind.mockReset()
  fixture.execute.mockReset().mockResolvedValue({
    status: 'ok',
    result: { text: 'Local report result', records: [] },
    projection: { status: 'local_only' },
    requiresReview: false,
  })
  const first = binding()
  const second = binding()
  fixture.bind.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const ask = await bindNativeChatReply('CURSOR', 'model', undefined, 'project-1')
  expect(await ask('Explain the saved report', new AbortController().signal)).toMatchObject({
    status: 'completed',
    text: 'Local report result',
  })
  expect(fixture.bind).toHaveBeenCalledTimes(2)
  expect(first.run).toHaveBeenCalledTimes(1)
  expect(second.run).toHaveBeenCalledTimes(1)
  expect(fixture.execute).toHaveBeenCalledWith('read_saved_report_summary', '{"reportId":"report-1"}')
  expect(second.run.mock.calls[0]?.[0]).not.toContain('Local report result')
})

it('refuses a discovered follow-up after the provider account changes', async () => {
  fixture.bind.mockReset()
  fixture.execute.mockReset()
  const first = binding()
  const second = binding('replacement')
  fixture.bind.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const ask = await bindNativeChatReply('CURSOR', 'model', undefined, 'project-1')
  await expect(ask('Explain the saved report', new AbortController().signal)).rejects.toThrow(/check grok build/i)
  expect(second.run).not.toHaveBeenCalled()
  expect(fixture.execute).not.toHaveBeenCalled()
})

it('rebinds a single-use Claude Code sender for discovery', async () => {
  fixture.claudeBind.mockReset()
  fixture.execute.mockReset().mockResolvedValue({
    status: 'ok',
    result: { text: 'Local report result', records: [] },
    projection: { status: 'local_only' },
    requiresReview: false,
  })
  const sender = (response: string) => {
    let consumed = false
    const run = vi.fn(async () => {
      if (consumed) throw new Error('Claude sender was reused')
      consumed = true
      return response
    })
    return {
      identity: { accountFingerprint: 'same', executableSha256: 'a'.repeat(64), protocol: 'claude-code-print/v1' },
      modelOptions: async () => [{ value: 'sonnet' }],
      run,
    }
  }
  const first = sender('APPRAISE_DISCOVER:reports')
  const second = sender('APPRAISE_TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}')
  fixture.claudeBind.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const ask = await bindNativeChatReply('CLAUDE_CODE', 'sonnet', undefined, 'project-1')
  expect(await ask('Explain report', new AbortController().signal)).toMatchObject({
    status: 'completed',
    text: 'Local report result',
  })
  expect(fixture.claudeBind).toHaveBeenCalledTimes(2)
  expect(first.run).toHaveBeenCalledTimes(1)
  expect(second.run).toHaveBeenCalledTimes(1)
})

it('uses separate same-account, tool-free native workers and returns only the primary synthesis', async () => {
  const { chatTurnPolicy } = await import('./chat-turn-policy')
  fixture.execute.mockReset()
  fixture.claudeBind.mockReset()
  const runs = ['APPRAISE_DELEGATE:{"tasks":["risks"]}', 'Worker notes', 'Primary conclusion'].map(response =>
    vi.fn<(prompt: string, schema: unknown, preferences: unknown) => Promise<string>>(async () => response),
  )
  for (const run of runs)
    fixture.claudeBind.mockResolvedValueOnce({
      identity: { accountFingerprint: 'account', executableSha256: 'a'.repeat(64) },
      modelOptions: async () => [{ value: 'haiku' }, { value: 'opus' }],
      run,
    })
  const ask = await bindNativeChatReply('CLAUDE_CODE', 'opus', undefined, 'project-1')
  const selection = {
    provider: 'CLAUDE_CODE' as const,
    model: 'opus',
    routing: { secondaryModel: 'haiku', delegate: true, autoRoute: false, maxWorkers: 1 as const },
  }
  await chatTurnPolicy.run({ selection, project: 'project-1', conversation: 'c' }, async () => {
    expect(await ask('Analyze risks', new AbortController().signal)).toEqual({
      status: 'completed',
      text: 'Primary conclusion',
    })
  })
  expect(runs[1].mock.calls[0][2]).toMatchObject({ managedWorkerModel: 'haiku' })
  expect(runs[1].mock.calls[0][0]).not.toMatch(/APPRAISE_|project-1/)
  expect(runs[2].mock.calls[0][0]).toContain('Worker notes')
  expect(fixture.execute).not.toHaveBeenCalled()
})

it('keeps the Grok model pair through worker and synthesis and hides routing instructions', async () => {
  const { chatTurnPolicy, replyPrefix } = await import('./chat-turn-policy')
  const { chatReplyProgress, markChat } = await import('./chat-reply-progress')
  fixture.bind.mockReset()
  fixture.execute.mockReset()
  const prompts: string[] = []
  try {
    const selection = {
      provider: 'CURSOR' as const,
      model: 'auto',
      routing: { secondaryModel: 'fast', autoRoute: true, delegate: true, maxWorkers: 1 as const },
    }
    for (const answer of [
      'APPRAISE_DELEGATE:risks',
      'Check duplicate submissions',
      'Test two simultaneous requests.',
    ]) {
      fixture.bind.mockResolvedValueOnce({
        ...binding(),
        modelOptions: async () => [{ value: 'auto' }, { value: 'fast' }],
        run: async (
          prompt: string,
          _schema: unknown,
          _prefs: unknown,
          _signal: AbortSignal,
          _progress: unknown,
          delta: (s: string) => void,
        ) => {
          prompts.push(prompt)
          markChat('promptWritten')
          delta(answer.slice(0, 5))
          delta(answer.slice(5))
          return answer
        },
      })
    }
    const ask = await bindNativeChatReply('CURSOR', 'auto', undefined, 'p', 'fast')
    const visible = vi.fn()
    const progress = vi.fn()
    await chatReplyProgress.run(progress, () =>
      chatTurnPolicy.run({ selection, project: 'p', conversation: 'c' }, async () => {
        expect(await ask('Delegate a risk review', new AbortController().signal, visible)).toMatchObject({
          status: 'completed',
          text: 'Test two simultaneous requests.',
        })
        expect(replyPrefix('Grok Build')).toContain('auto · 1 × fast')
      }),
    )
    expect(progress.mock.calls.map(([event]) => event)).toEqual([
      { kind: 'activity', stage: 'working' },
      { kind: 'activity', stage: 'delegating' },
      { kind: 'completed', stage: 'delegating' },
      { kind: 'activity', stage: 'synthesizing' },
    ])
    expect(fixture.bind.mock.calls.map(([opts]) => opts)).toEqual([
      { project: 'p', model: 'auto', secondaryModel: 'fast' },
      { project: 'p', model: 'fast', secondaryModel: 'auto' },
      { project: 'p', model: 'auto', secondaryModel: 'fast' },
    ])
    expect(prompts[0]).toContain('APPRAISE_DELEGATE:risks')
    expect(prompts[1]).toContain('already the assigned secondary analyst')
    expect(prompts[2]).toContain('already completed delegation to 1 secondary worker')
    expect(prompts[2]).toContain('Check duplicate submissions')
    expect(visible).not.toHaveBeenCalled()
    expect(fixture.execute).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})
