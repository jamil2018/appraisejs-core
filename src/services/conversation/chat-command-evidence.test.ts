import { expect, it, vi } from 'vitest'

const execute = vi.hoisted(() => vi.fn())
vi.mock('./project-chat-tools', () => ({ bindProjectChatTools: () => ({ execute }) }))

import { prepareCommandEvidence } from './chat-command-evidence'

it('uses a concise summary prompt only for an exact summary command and preserves the scoped observation', async () => {
  execute.mockResolvedValue({
    status: 'ok',
    requiresReview: false,
    result: { text: '0 saved scenarios', records: [] },
    projection: { status: 'ok', data: { savedScenarioCount: 0 } },
  })
  const signal = new AbortController().signal
  const summary = await prepareCommandEvidence('/scenarios summarize', 'project', signal)
  expect(summary?.prompt).toContain('Briefly summarize')
  expect(summary?.prompt).toContain('"savedScenarioCount":0')
  expect(summary?.prompt).not.toContain('Question:')
  const detailed = await prepareCommandEvidence('/scenarios explain the count', 'project', signal)
  expect(detailed?.prompt).toContain('Question: "explain the count"')
  expect(detailed?.prompt.length).toBeGreaterThan(summary!.prompt.length)
  expect(execute).toHaveBeenCalledTimes(2)
  expect(execute).toHaveBeenCalledWith('saved_scenario_inventory', '{}')
})
