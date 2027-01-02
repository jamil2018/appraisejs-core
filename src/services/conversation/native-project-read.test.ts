import { expect, it, vi } from 'vitest'

import type { ProjectChatTools } from './project-chat-tools'
import { nativeProjectRead } from './native-project-read'

const signal = new AbortController().signal
const record = { kind: 'REPORT' as const, id: 'report-1', title: 'Open report' }
function setup() {
  const execute = vi.fn<ProjectChatTools['execute']>().mockResolvedValue({
    status: 'ok',
    result: { text: 'A local report summary.', records: [record] },
    projection: { status: 'local_only' },
    requiresReview: false,
  })
  const tools = {
    execute,
    capabilities: [{ name: 'read_saved_report_summary', kind: 'read', output: 'local only' }],
    definitions: [
      {
        type: 'function',
        name: 'read_saved_report_summary',
        description: 'Read one saved report.',
        parameters: { type: 'object', properties: { reportId: { type: 'string' } }, required: ['reportId'] },
        strict: true,
      },
    ],
  } as unknown as ProjectChatTools
  return { execute, read: nativeProjectRead(tools, 'Explain report report-1') }
}

it('discovers a category and executes only a selected validated tool inside Appraise', async () => {
  const { read, execute } = setup()
  expect(read.prompt).toContain('reports =')
  expect(read.prompt).not.toContain('reportId')
  const send = vi.fn(async (prompt: string, onDelta: (text: string) => void) => {
    expect(prompt).toContain('read_saved_report_summary')
    expect(prompt).toContain('reportId')
    expect(prompt).not.toContain('A local report summary.')
    onDelta('APPRAISE_')
    onDelta('TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}')
    return 'APPRAISE_TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}'
  })
  const result = await read.resolveWithDiscovery('APPRAISE_DISCOVER:reports', signal, send)
  expect(send).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledWith('read_saved_report_summary', '{"reportId":"report-1"}')
  expect(result).toEqual({ text: 'A local report summary.', records: [record] })
})

it('rejects unknown categories, undiscovered tools and invalid arguments without execution', async () => {
  const { read, execute } = setup()
  const send = vi.fn(async () => 'APPRAISE_TOOL:{"name":"delete_scenario","arguments":{}}')
  expect((await read.resolveWithDiscovery('APPRAISE_DISCOVER:secrets', signal, send)).text).toContain(
    'could not verify',
  )
  expect(send).not.toHaveBeenCalled()
  expect((await read.resolveWithDiscovery('APPRAISE_DISCOVER:reports', signal, send)).text).toContain(
    'unavailable tool',
  )
  expect(execute).not.toHaveBeenCalled()
})

it('keeps discovery markers out of streamed text and stops after cancellation', async () => {
  const preview = vi.fn()
  const { execute } = setup()
  const tools = {
    execute,
    capabilities: [],
    definitions: [],
  } as unknown as ProjectChatTools
  const read = nativeProjectRead(tools, 'Hello', preview)
  read.delta('APPRAISE_DIS')
  read.delta('COVER:reports')
  expect(preview).not.toHaveBeenCalled()
  await expect(
    read.resolveWithDiscovery('APPRAISE_DISCOVER:reports', AbortSignal.abort(), async () => 'unused'),
  ).rejects.toThrow()
  expect(execute).not.toHaveBeenCalled()
})

it('does not execute a discovered tool when the turn stops during discovery', async () => {
  const { read, execute } = setup()
  const controller = new AbortController()
  await expect(
    read.resolveWithDiscovery('APPRAISE_DISCOVER:reports', controller.signal, async () => {
      controller.abort()
      return 'APPRAISE_TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}'
    }),
  ).rejects.toThrow()
  expect(execute).not.toHaveBeenCalled()
})

it('provides previous exchanges for a continuation without turning them into a tool grant', async () => {
  const { chatTurnPolicy } = await import('./chat-turn-policy')
  const history = [
    { role: 'user' as const, content: 'Test Blogen search' },
    { role: 'assistant' as const, content: 'Check a known title' },
  ]
  await chatTurnPolicy.run(
    {
      project: 'p',
      conversation: 'c',
      selection: { provider: 'CURSOR', model: 'default[]' },
      history,
      memory: 'Search supports title matching',
    },
    async () => {
      const { read, execute } = setup()
      expect(read.prompt).toContain(JSON.stringify(history))
      expect(read.prompt).toContain('Search supports title matching')
      expect(read.continuationPrompt).toContain('Search supports title matching')
      expect(read.continuationPrompt).not.toContain(JSON.stringify(history))
      expect(read.continuationPrompt).toContain('User message:')
      expect(read.prompt).toContain('concrete checks and expected outcomes')
      await read.resolveWithDiscovery('APPRAISE_DISCOVER:reports', signal, async prompt => {
        expect(prompt).toContain(JSON.stringify(history))
        expect(prompt).toContain('Search supports title matching')
        return 'A plain reply.'
      })
      expect(execute).not.toHaveBeenCalled()
    },
  )
  expect(setup().read.prompt).not.toContain('Blogen')
})

it('runs one leading command and drops the explanation a model adds after it', async () => {
  const { read, execute } = setup()
  const command = 'APPRAISE_TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}'
  const send = vi.fn(async () => `${command}\n\nThe summary tool can read this report.`)
  const result = await read.resolveWithDiscovery('APPRAISE_DISCOVER: reports\n\nLooking for reports.', signal, send)
  expect(execute).toHaveBeenCalledExactlyOnceWith('read_saved_report_summary', '{"reportId":"report-1"}')
  expect(result.text).toBe('A local report summary.')
})

it('runs only the first of several commands, wherever it starts a line', async () => {
  const { read, execute } = setup()
  const command = 'APPRAISE_TOOL:{"name":"read_saved_report_summary","arguments":{"reportId":"report-1"}}'
  const send = vi.fn(async () => `I need the saved report.\n${command} APPRAISE_DISCOVER:changes\n${command}`)
  const result = await read.resolveWithDiscovery('That needs a lookup.\nAPPRAISE_DISCOVER:reports', signal, send)
  expect(execute).toHaveBeenCalledExactlyOnceWith('read_saved_report_summary', '{"reportId":"report-1"}')
  expect(result.text).toBe('A local report summary.')
})

it('leaves a command mentioned inside a sentence as text', async () => {
  const { read, execute } = setup()
  const answer = 'Appraise reads records with APPRAISE_READ:latest_saved_report commands.'
  expect((await read.resolveWithDiscovery(answer, signal, vi.fn())).text).toBe(answer)
  expect(execute).not.toHaveBeenCalled()
})

it('previews the words before a command without showing the command', () => {
  const shown: string[] = []
  const { execute } = setup()
  const tools = { execute, capabilities: [], definitions: [] } as unknown as ProjectChatTools
  const read = nativeProjectRead(tools, 'List tests', text => shown.push(text))
  for (const part of ['One mo', 'ment.\nAPP', 'RAISE_DISC', 'OVER:workspace\nMore']) read.delta(part)
  expect(shown.join('')).toBe('One moment.\n')
})

it('refuses several direct reads instead of running the first', async () => {
  const { read, execute } = setup()
  const answer = 'Checking.\nAPPRAISE_READ:latest_saved_report\nAPPRAISE_READ:latest_saved_report'
  expect(await read.resolve(answer, signal)).toContain('No lookup ran')
  expect(execute).not.toHaveBeenCalled()
})

it('sends each result back so the provider can look further and write the answer', async () => {
  const names = ['list_test_runs', 'read_test_run']
  const execute = vi
    .fn<ProjectChatTools['execute']>()
    .mockResolvedValueOnce({
      status: 'ok',
      result: { text: 'Found 1 run.', records: [record] },
      projection: { status: 'ok', data: { runId: 'run-1' } },
      requiresReview: false,
      shared: true,
    })
    .mockResolvedValueOnce({
      status: 'ok',
      result: { text: '4 of 6 scenarios passed.', records: [] },
      projection: { status: 'ok', data: { error: 'Cart total was 0' } },
      requiresReview: false,
      shared: true,
    })
  const tools = {
    execute,
    capabilities: names.map(name => ({ name, kind: 'read', output: 'local only' })),
    definitions: names.map(name => ({ type: 'function', name, description: name, parameters: {}, strict: true })),
  } as unknown as ProjectChatTools
  const command = (name: string) => `APPRAISE_TOOL:{"name":"${name}","arguments":{}}`
  const read = nativeProjectRead(tools, 'Why did checkout fail?')
  expect(read.prompt).toContain('list_test_runs')
  const send = vi
    .fn<(prompt: string) => Promise<string>>()
    .mockResolvedValueOnce(command('read_test_run'))
    .mockResolvedValueOnce('The cart total was 0.')
  expect(await read.resolveWithDiscovery(command('list_test_runs'), signal, send)).toEqual({
    text: 'The cart total was 0.',
    records: [record],
    lookup: true,
  })
  expect(send.mock.calls[0]![0]).toContain('run-1')
  expect(send.mock.calls[1]![0]).toContain('Cart total was 0')

  // Without a usable answer, the person still sees what was read.
  execute.mockReset().mockResolvedValue({
    status: 'ok',
    result: { text: 'Found 1 run.', records: [] },
    projection: { status: 'ok', data: {} },
    requiresReview: false,
    shared: true,
  })
  const lost = await nativeProjectRead(tools, 'Runs?').resolveWithDiscovery(command('list_test_runs'), signal, () =>
    Promise.reject(new Error('Disconnected')),
  )
  expect(lost).toEqual({ text: 'Found 1 run.', records: [] })
})
