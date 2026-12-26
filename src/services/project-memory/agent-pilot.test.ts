import { describe, it, expect, vi } from 'vitest'
import { memoryTools, projectEvidence, compare } from '../../../e2e/helpers/agent-memory/tools'
import { scriptedCall } from '../../../e2e/helpers/agent-memory/script'
import type { MemoryFact } from './types'
import { bindProjectChatTools } from '@/services/conversation/project-chat-tools'
import { createChatCatalogue } from '@/services/conversation/chat-catalogue'

vi.mock('@/actions/project-memory/read', () => ({ readProjectMemoryAction: vi.fn() }))

const rule: MemoryFact = {
  kind: 'Approved requirement',
  feature: 'Free shipping',
  id: 'requirement:v1:minimum',
  source: 'Requirement review',
  statement: 'Free shipping starts at $97. The Explore heading is visible to visitors.',
  href: '/knowledge',
  state: 'Established',
  freshness: 'Current',
  recordedAt: '2026-01-01',
  revision: '1',
  needsReview: false,
}
const observed: MemoryFact = {
  ...rule,
  kind: 'Observation',
  statement: 'Cart 85 USD shipping free',
  id: 'quote:source:0',
  needsReview: true,
}

describe('controlled memory handoff', () => {
  it('leaves both the ordinary catalogue and registry closed even with the pilot flag', async () => {
    vi.stubEnv('APPRAISE_PROJECT_MEMORY_PILOT', '1')
    try {
      const tools = bindProjectChatTools('project')
      const catalogue = createChatCatalogue(tools)
      catalogue.discover(['workspace'])
      for (const name of ['read_project_memory', 'check_project_boundary']) {
        expect(catalogue.allowed(name)).toBe(false)
        expect(tools.definitions.some(tool => tool.name === name)).toBe(false)
        expect(await tools.execute(name, '{}')).toEqual({ status: 'invalid' })
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('accepts no scope parameter and declines stale, disputed or inferred amounts', () => {
    const { lookup } = memoryTools('p')
    const criteria = { feature: 'Free shipping', purpose: 'compare' }
    expect(lookup.schema.safeParse(criteria).success).toBe(true)
    for (const key of ['accountKey', 'projectId', 'environmentId', 'amount']) {
      expect(lookup.schema.safeParse({ ...criteria, [key]: 'other' }).success).toBe(false)
    }
    const data = projectEvidence([
      { ...rule, state: 'Disputed' },
      { ...rule, freshness: 'Stale' },
      { ...rule, kind: 'User assertion' },
      { ...observed, statement: 'Arbitrary text' },
      { ...observed, kind: 'Test intent' },
    ])
    expect(data.rules).toEqual([])
    expect(data.quotes).toEqual([])
  })
  it('links a case to one matching capture and declines to guess between two', () => {
    const intent: MemoryFact = { ...observed, id: 'case:1', kind: 'Test intent' }
    const single = projectEvidence([intent, observed, { ...observed, id: 'quote:other', feature: 'Other' }])
    expect(single.quotes).toHaveLength(1)
    expect(single.intent).toEqual([{ id: intent.id, match: observed.id }])
    const repeat = projectEvidence([intent, observed, { ...observed, id: 'quote:another' }])
    expect(repeat.intent).toEqual([{ id: intent.id, match: null }])
    expect(repeat.rules).toEqual([])
  })
  it('derives the plan from returned tool data and refuses mismatched citations or amounts', () => {
    const data = projectEvidence([observed, rule])
    const call = scriptedCall([
      { role: 'user', content: 'Contrast the delivery evidence.' },
      { call_id: 'discover_tools', output: JSON.stringify({ available: ['read_project_memory'] }) },
      { call_id: 'read_project_memory', output: JSON.stringify({ status: 'ok', data }) },
    ])
    const args = JSON.parse(call!.arguments)
    expect(args).toEqual({ requirement: rule.id, observations: [observed.id], below: 96, at: 97 })
    expect(compare(data, args)).toContain('Potential discrepancy at $85')
    expect(compare(data, { ...args, below: 84, at: 85 })).toBeUndefined()
    expect(compare(data, { ...args, observations: ['quote:other:1'] })).toBeUndefined()
    expect(compare(data, { ...args, requirement: 'requirement:new:minimum' })).toBeUndefined()
    expect(compare({ ...data, rules: [...data.rules, { id: 'second', dollars: 86 }] }, args)).toBeUndefined()
  })
})
