import { it, expect, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { KnowledgeItem } from './project-knowledge-service'
import { activeKnowledge } from './project-knowledge-service'
import { agentMemory, readAgentMemory } from './agent-memory'

vi.mock('./project-knowledge-service', () => ({ activeKnowledge: vi.fn() }))
function item(statement: string): KnowledgeItem {
  return {
    kind: 'behavior',
    statement,
    runs: [{ id: 'private-run', completedAt: new Date() }],
    sources: [
      {
        journeyId: 'private-journey',
        id: 'private-revision',
        anchor: 'private-anchor',
        revision: 1,
        features: [{ path: ['Explore', 'Search'], relationships: [{ kind: 'opens', path: ['Articles'] }] }],
      },
    ],
  }
}
const client = {
  environment: { findMany: vi.fn(async () => [{ passwordEnvironmentVariable: 'AGENT_MEMORY_FIXTURE' }]) },
} as unknown as PrismaClient
it('shares only scoped, relevant, safe summaries and never passes identifiers or raw evidence', async () => {
  vi.stubEnv('AGENT_MEMORY_FIXTURE', 'sensitive-value')
  try {
    vi.mocked(activeKnowledge).mockResolvedValue([
      item('Search for a title'),
      item('Find sensitive-value'),
      item('View /Users/alice/private'),
      { ...item('Unresolved'), needsReview: true },
      { ...item('Change billing'), sources: [] },
    ])
    const memory = await agentMemory(client, 'project', 'How does search work?', 'CHAT')
    expect(activeKnowledge).toHaveBeenCalledWith('project', client)
    expect(memory).toContain('Verified')
    expect(memory).toContain('Search for a title')
    expect(memory).toContain('Explore / Search opens Articles')
    expect(memory).not.toMatch(/private-|sensitive-value|Unresolved|alice|billing/)
    expect(await agentMemory(client, 'project', 'Shipping', 'REQUIREMENT_ANALYZER')).toBe('')
  } finally {
    vi.unstubAllEnvs()
  }
})
it('limits background, preserves role instructions and omits it if retrieval fails', async () => {
  vi.mocked(activeKnowledge).mockResolvedValue(Array.from({ length: 40 }, (_, i) => item('Search option ' + i)))
  expect(await readAgentMemory(client, 'p', 'Search')).toHaveLength(24)
  const memory = await agentMemory(client, 'p', 'Search', 'AUTOMATOR')
  expect(memory.match(/Search option/g)).toHaveLength(8)
  expect(memory).toContain('Preserve their exact assertions')
  expect(await agentMemory(client, 'p', 'Search', 'REQUIREMENT_ANALYZER')).toContain('without support from the brief')
  vi.mocked(activeKnowledge).mockRejectedValueOnce(new Error('Unavailable'))
  expect(await agentMemory(client, 'p', 'Search', 'TRIAGER')).toBe('')
})

it('excludes findings from the report being investigated', async () => {
  vi.mocked(activeKnowledge).mockResolvedValue([item('Existing approved behavior')])
  await readAgentMemory(client, 'p', 'Existing behavior', 'report-under-investigation')
  expect(activeKnowledge).toHaveBeenLastCalledWith('p', client, {
    excludeInvestigationReportId: 'report-under-investigation',
  })
})
