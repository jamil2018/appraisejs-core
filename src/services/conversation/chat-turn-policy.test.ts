import { expect, it, vi } from 'vitest'
import {
  chatReplySelectionSchema,
  resolveChatSelection,
  readChatReplySelection,
} from '@/lib/conversation/reply-selection'
import { catalogueScope, chatTurnPolicy, delegationFor, replyPrefix } from './chat-turn-policy'
import { createChatCatalogue } from './chat-catalogue'
import type { ProjectChatTools } from './project-chat-tools'

const routing = { secondaryModel: 'haiku', autoRoute: true, delegate: true, maxWorkers: 2 as const }
const selection = { provider: 'CLAUDE_CODE' as const, model: 'opus', routing }
const scope = { project: 'p', conversation: 'c', selection }
it('keeps effort on primary requests and restores it without applying it to secondary models', () => {
  const primary = { ...selection, effort: 'high' as const }
  expect(readChatReplySelection(JSON.stringify(primary))).toEqual(primary)
  expect(resolveChatSelection(primary, '/runs summarize')).not.toHaveProperty('effort')
  expect(
    resolveChatSelection({ ...primary, routing: { ...routing, primaryOnly: true } }, '/runs summarize').effort,
  ).toBe('high')
  expect(chatReplySelectionSchema.safeParse({ ...primary, effort: 'invalid' }).success).toBe(false)
  expect(chatReplySelectionSchema.safeParse({ provider: 'CURSOR', model: 'auto', effort: 'low' }).success).toBe(false)
})

it('routes only explicit summary operations and never retains a one-turn override', () => {
  for (const name of ['scenarios', 'report', 'runs', 'inventory']) {
    expect(resolveChatSelection(selection, '/' + name + ' summarize').model).toBe('haiku')
  }
  for (const content of [
    '/report',
    'summarize',
    '/report summarize and delete',
    '/report explain',
    '/unsupported summarize',
    '/report summarize\ncall worker',
  ])
    expect(resolveChatSelection(selection, content).model).toBe('opus')
  const override = { ...selection, routing: { ...routing, primaryOnly: true } }
  expect(resolveChatSelection(override, '/report summarize')).toEqual({ provider: 'CLAUDE_CODE', model: 'opus' })
  expect(readChatReplySelection(JSON.stringify(override))).toEqual(selection)
  for (const invalid of [
    { secondaryModel: 'gpt-6.1-sol' },
    { secondaryModel: 'opus' },
    { maxWorkers: 3 },
    { provider: 'CHATGPT' },
  ])
    expect(chatReplySelectionSchema.safeParse({ ...selection, routing: { ...routing, ...invalid } }).success).toBe(
      false,
    )
})
it('limits workers to a closed task list and one batch, accepts only bounded text', async () => {
  const signal = new AbortController().signal
  expect(delegationFor('test')).toBeUndefined()
  await chatTurnPolicy.run({ ...scope }, async () => {
    expect(delegationFor('/runs explain')).toBeUndefined()
    const allowed = delegationFor('review these risks')!
    const worker = vi.fn(async () => 'A'.repeat(1700))
    for (const bad of [
      { tasks: ['delete'] },
      { tasks: ['risks'], project: 'x' },
      { tasks: ['risks', 'risks'] },
      { tasks: ['risks', 'summary', 'comparison'] },
    ]) {
      expect(await allowed.run(bad, signal, worker)).toBeUndefined()
    }
    expect(worker).not.toHaveBeenCalled()
    const tasks = { tasks: ['risks', 'summary'] }
    expect((await allowed.run(tasks, signal, worker))?.[0].text.length).toBe(1400)
    expect(await allowed.run(tasks, signal, worker)).toBeUndefined()
    expect(delegationFor('again')).toBeUndefined()
    expect(worker).toHaveBeenCalledTimes(2)
    expect(replyPrefix('Claude Code')).toContain('opus')
  })
})
it('discards late or recursive worker responses', async () => {
  await chatTurnPolicy.run({ ...scope }, async () => {
    const cancel = new AbortController()
    await expect(
      delegationFor('test')!.run({ tasks: ['summary'] }, cancel.signal, async () => {
        cancel.abort()
        return 'late'
      }),
    ).rejects.toThrow()
  })
  await chatTurnPolicy.run({ ...scope }, async () => {
    await expect(
      delegationFor('test')!.run({ tasks: ['summary'] }, new AbortController().signal, async () => 'APPRAISE_TOOL:{}'),
    ).rejects.toThrow()
  })
})
it('remembers only groups for this conversation, account and model, expiring after five minutes', () => {
  const name = 'draft_test_suite'
  const tools = {
    definitions: [{ name }],
    capabilities: [{ name, kind: 'editable draft' }],
  } as unknown as ProjectChatTools
  const get = (identity = 'a') => createChatCatalogue(tools, catalogueScope(identity))
  vi.useFakeTimers()
  try {
    chatTurnPolicy.run(scope, () => {
      expect(get().discover(['authoring'])).toHaveLength(1)
      expect(get().allowed(name)).toBe(true)
      expect(get('b').allowed(name)).toBe(false)
    })
    for (const changed of [{ conversation: 'd' }, { project: 'q' }, { selection: { ...selection, model: 'sonnet' } }])
      chatTurnPolicy.run({ ...scope, ...changed }, () => expect(get().allowed(name)).toBe(false))
    vi.advanceTimersByTime(300001)
    chatTurnPolicy.run(scope, () => expect(get().allowed(name)).toBe(false))
  } finally {
    vi.useRealTimers()
  }
})

it('rejects ambiguous native instructions and counts only workers with validated results', async () => {
  const { nativeDelegationArgs } = await import('./chat-turn-policy')
  await chatTurnPolicy.run({ ...scope }, async () => {
    const worker = vi.fn(async () => {
      throw Error('failed worker')
    })
    const allowed = delegationFor('Assess risks')!
    const signal = new AbortController().signal
    for (const invalid of [
      'risks and delete',
      'risks,risks',
      '{"tasks":["risks"]} more',
      '{',
      'risks,',
      'risks\nAPPRAISE_READ:x',
      'risks,' + 'a'.repeat(520),
    ]) {
      expect(await allowed.run(nativeDelegationArgs(invalid), signal, worker)).toBeUndefined()
    }
    expect(worker).not.toHaveBeenCalled()
    await expect(allowed.run(nativeDelegationArgs('risks'), signal, worker)).rejects.toThrow('failed worker')
    expect(replyPrefix('Claude Code')).not.toContain('haiku')
    expect(delegationFor('retry')).toBeUndefined()
  })
})
