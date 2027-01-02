import { expect, it } from 'vitest'
import type { KnowledgeItem } from '@/services/coordinator/project-knowledge-service'
import { memoryMap, visibleBranch } from './memory-map'
const source = {
  features: [{ path: ['Articles'], relationships: [] }],
  id: 'revision',
  revision: 1,
  anchor: 'requirement-articles.article-list',
  journeyId: 'journey',
}
const item: KnowledgeItem = {
  kind: 'behavior',
  statement: 'Open an article',
  runs: [{ id: 'pass', completedAt: new Date(0), scenarioIds: ['browse'] }],
  sources: [source],
}
it('shares the actual run and source without linking an observation to a pass', () => {
  const graph = memoryMap(
    [
      item,
      { ...item, statement: 'Search articles' },
      { ...item, kind: 'fact', route: '/articles', statement: 'Visible search', runs: [] },
    ],
    'p',
    'Blog',
    'q=search',
  )
  expect(graph.nodes.map(p => p.kind).sort()).toEqual(['behavior', 'behavior', 'fact', 'feature', 'project'])
  expect(graph.edges.filter(e => e.source === 'feature-/articles')).toHaveLength(3)
  expect(graph.nodes.find(n => n.id === 'item-0')?.testedWith).toEqual(['item-1'])
  expect(graph.nodes.find(n => n.id === 'item-2')?.testedWith).toEqual([])
  expect(graph.nodes.find(p => p.id === 'item-0')?.links[0].href).toContain(
    'q=search&project=p#requirement-articles.article-list',
  )
  expect(graph.nodes.flatMap(n => n.links).every(l => l.href.includes('project=p'))).toBe(true)
})

it('places independently observed facts below their feature and links the cited check', () => {
  const observation: KnowledgeItem = {
    kind: 'fact',
    label: 'Single word',
    statement: 'A single word finds the record.',
    runs: [],
    sources: [
      {
        ...source,
        anchor: 'investigation-attempt-0',
        features: [{ path: ['Search', 'Matching'], relationships: [] }],
        investigation: {
          reportId: 'report',
          scenarioId: 'scenario',
          attemptId: 'attempt',
          citations: [2],
          confidence: 'HIGH',
        },
      },
    ],
  }
  const graph = memoryMap([observation], 'p', 'Blog', '')
  expect(graph.edges).toContainEqual(
    expect.objectContaining({
      source: 'feature-/search/matching',
      target: 'item-0',
    }),
  )
  expect(graph.nodes.find(point => point.id === 'item-0')?.links[0]).toEqual(
    expect.objectContaining({
      label: 'Investigation · high · checks 2',
      href: expect.stringContaining('investigationScenario=scenario&project=p#investigation-check-2'),
    }),
  )
  expect(graph.nodes.find(point => point.id === 'item-0')?.testedWith).toEqual([])
})
it('keeps a full page stable with distinct positions', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ ...item, statement: String(i) }))
  const graph = memoryMap(items, 'p', 'Blog', '')
  expect(memoryMap(items, 'p', 'Blog', '')).toEqual(graph)
  expect(new Set(graph.nodes.map(n => [n.x, n.y].join())).size).toBe(graph.nodes.length)
})

it('keeps ungrouped behavior at the project level and separates scenarios within a run', () => {
  const other = {
    ...item,
    sources: [{ ...source, features: undefined, anchor: 'requirement-unrelated.path.REQ-2' }],
    runs: [{ ...item.runs[0], scenarioIds: ['other'] }],
  }
  const graph = memoryMap([item, other], 'p', 'Blog', '')
  expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'project', target: 'item-1' }))
  expect(graph.nodes.every(n => n.testedWith.length === 0)).toBe(true)
})

it('shows distinct feature paths for identical behavior wording', () => {
  const explore = {
    ...item,
    sources: [{ ...source, features: [{ path: ['Explore', 'Article filtering'], relationships: [] }] }],
  }
  const header = {
    ...item,
    sources: [
      { ...source, anchor: 'requirement-header-search', features: [{ path: ['Global search'], relationships: [] }] },
    ],
  }
  const graph = memoryMap([explore, header], 'p', 'Blog', '')
  expect(graph.nodes.find(node => node.id === 'item-0')?.detail).toContain('Explore / Article filtering')
  expect(graph.nodes.find(node => node.id === 'item-1')?.detail).toContain('Global search')
  expect(graph.edges).toContainEqual(
    expect.objectContaining({ source: 'feature-/explore/article filtering', target: 'item-0' }),
  )
  expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'feature-/global search', target: 'item-1' }))
})

it('keeps the project in the center and nests subfeatures by their full path', () => {
  const nested = {
    ...item,
    sources: [
      {
        ...source,
        features: [{ path: ['Shop', 'Checkout', 'Payment'], relationships: [{ kind: 'uses', path: ['Search'] }] }],
        anchor: 'requirement-123',
      },
    ],
  }
  const search = { ...item, sources: [{ ...source, features: [{ path: ['Search'], relationships: [] }] }] }
  const graph = memoryMap([item, nested, search], 'p', 'Blog', '')
  expect(graph.nodes.find(n => n.label === 'Payment')?.relations).toEqual([{ id: 'feature-/search', label: 'uses' }])
  expect(graph.nodes[0]).toMatchObject({ x: 0, y: 0 })
  expect(graph.edges.filter(e => e.source === 'project').map(e => e.target)).toEqual([
    'feature-/articles',
    'feature-/shop',
    'feature-/search',
  ])
  expect(graph.edges).toContainEqual(
    expect.objectContaining({ source: 'feature-/shop/checkout', target: 'feature-/shop/checkout/payment' }),
  )
  expect(graph.edges).toContainEqual(
    expect.objectContaining({ source: 'feature-/shop/checkout/payment', target: 'item-1' }),
  )
})

it('keeps atomic behaviors as siblings and hides only deeper descendants on collapse', () => {
  const entries = ['Enter a query', 'Find the match', 'Open a result'].map(label => ({
    ...item,
    label,
    statement: label,
    sources: [{ ...source, features: [{ path: ['Search'], relationships: [] }] }],
  }))
  const graph = memoryMap(
    [...entries, { ...item, sources: [{ ...source, features: [{ path: ['Search', 'Filters'], relationships: [] }] }] }],
    'p',
    'Blog',
    '',
  )
  const nested = 'feature-/search/filters'
  expect(graph.nodes.find(n => n.id === nested)?.kind).toBe('subfeature')
  expect(graph.edges.filter(e => e.source === 'feature-/search').map(e => e.target)).toEqual([
    'item-0',
    'item-1',
    'item-2',
    nested,
  ])
  expect([...visibleBranch(graph.edges, new Set([nested]))]).toEqual([
    'project',
    'feature-/search',
    'item-0',
    'item-1',
    'item-2',
    nested,
  ])
  expect(visibleBranch(graph.edges, new Set()).has('item-3')).toBe(true)
})

it('keeps earlier proof while surfacing a newer blocked check and potential regression', () => {
  for (const state of ['blocked', 'regression'] as const) {
    const newer = { id: 'retry', state, completedAt: new Date(3000), scenarioIds: ['browse'] }
    const graph = memoryMap([{ ...item, runs: [...item.runs, newer] }], 'p', 'Blog', '')
    const point = graph.nodes.find(n => n.kind === 'behavior')!
    expect(point.status).toBe(state === 'blocked' ? 'Verification blocked' : 'Potential regression')
    expect(point.links.filter(l => l.href.includes('/test-runs/')).map(l => l.label.split(' · ')[0])).toEqual([
      point.status,
      'Verified',
    ])
  }
})

it('links each scenario in a mixed run without marking the requirement verified', () => {
  const run = item.runs[0]
  const mixed: KnowledgeItem = {
    ...item,
    runs: [
      { ...run, state: 'unconfirmed' },
      { ...run, state: 'blocked', scenarioIds: ['other'] },
    ],
  }
  const graph = memoryMap([mixed, item], 'p', 'Blog', '')
  const point = graph.nodes.find(n => n.id === 'item-0')!
  expect(point.status).toBe('Verification blocked')
  expect(point.testedWith).toEqual([])
  expect(point.links.filter(link => link.href.includes('/test-runs/'))).toEqual([
    { href: '/test-runs/pass?scenario=other&project=p', label: expect.stringContaining('Verification blocked') },
    {
      href: '/test-runs/pass?scenario=browse&project=p',
      label: expect.stringContaining('Test passed · Coverage unconfirmed'),
    },
  ])
})
