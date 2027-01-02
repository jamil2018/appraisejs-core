import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { it, expect } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { portableKnowledge } from '@/services/automation-repository/definitions'
import { packageFiles } from '@/services/automation-repository/layout'
import type { KnowledgeItem } from './project-knowledge-service'
import {
  reconcileBehaviors,
  reclassifyBehavior,
  applyKnowledge,
  persistKnowledge,
  knowledgeContext,
  understandingId,
} from './project-understandings'

it('makes an investigation fact available as sourced, confidence-labeled project memory', () => {
  const item: KnowledgeItem = {
    kind: 'fact',
    label: 'Partial matching',
    statement: 'A shortened term returns the current record.',
    runs: [],
    sources: [
      {
        id: 'revision',
        revision: 2,
        journeyId: 'journey',
        anchor: 'investigation-attempt-0',
        features: [{ path: ['Search', 'Matching'], relationships: [] }],
        investigation: {
          reportId: 'report',
          scenarioId: 'scenario',
          attemptId: 'attempt',
          citations: [2],
          confidence: 'MEDIUM',
        },
      },
    ],
  }
  expect(knowledgeContext('p', [item], 'Search matching')).toMatchObject([
    {
      summary: {
        kind: 'fact',
        observedConfidence: 'MEDIUM',
        features: ['Search / Matching'],
        statement: 'A shortened term returns the current record.',
      },
    },
  ])
})

function claim(id: string, statement = 'Find an article'): KnowledgeItem {
  return {
    kind: 'behavior',
    statement,
    runs: [],
    sources: [
      { id, revision: 1, journeyId: 'private-journey', discoveryId: 'private-discovery', anchor: 'requirement-a' },
    ],
  }
}
it('preserves classifications, deduplicates sources and keeps changed behavior reviewable across revisions', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-understandings-'))
  const db = path.join(root, 'db.sqlite')
  await copyMigratedTestDatabase(db)
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + db } } })
  try {
    await createTargetProjectFixture(client, {
      id: 'p',
      kind: 'REMOTE_BLACK_BOX',
      canonicalIdentity: 'url:https://p.example.test',
      normalizedRemoteOrigin: 'https://p.example.test',
      displayName: 'P',
      fingerprint: 'fingerprint-p',
    })
    const a = claim('a')
    a.label = 'Find'
    a.sources[0].features = [{ path: ['Search'], relationships: [] }]
    await client.$transaction(tx => persistKnowledge(tx, 'p', [a]))
    await client.$transaction(tx => persistKnowledge(tx, 'p', [claim('a')]))
    expect(await client.understandingSource.count()).toBe(1)
    const b = claim('b')
    await client.$transaction(tx => persistKnowledge(tx, 'p', [b]))
    expect(await client.projectUnderstanding.count()).toBe(1)
    expect(await client.understandingSource.count()).toBe(2)
    await applyKnowledge(client, 'p', [b])
    expect(b).toMatchObject({ label: 'Find', sources: [{ features: a.sources[0].features }] })
    const separate = claim('other')
    separate.sources[0].journeyId = 'other-journey'
    await applyKnowledge(client, 'p', [separate])
    expect(separate.sources[0].features).toBeUndefined()
    const row = await client.understandingSource.findFirstOrThrow({ where: { analysisId: 'a' } })
    await expect(
      reclassifyBehavior(client, 'other', row.id, ['Search'], ['Global search', 'Header results'], 'Submit'),
    ).rejects.toThrow()
    await reclassifyBehavior(client, 'p', row.id, ['Search'], ['Explore', 'Article filtering'], 'Filter articles')
    await expect(reclassifyBehavior(client, 'p', row.id, ['Search'], ['Other'], 'Other')).rejects.toThrow()
    await persistKnowledge(client, 'p', [a])
    const updated = claim('a')
    await applyKnowledge(client, 'p', [updated])
    expect(updated.sources[0].features?.[0].path).toEqual(['Explore', 'Article filtering'])
    expect(updated.label).toBe('Filter articles')
    expect(knowledgeContext('p', [updated], 'filter')[0].summary.label).toBe('Filter articles')
    const unrelated = claim('b')
    await applyKnowledge(client, 'other', [unrelated])
    expect(unrelated.label).toBeUndefined()
    const c = claim('c', 'Only members can search')
    await client.$transaction(tx => persistKnowledge(tx, 'p', [c]))
    await applyKnowledge(client, 'p', [c])
    expect(c.needsReview).toBe(true)
    expect(c.label).toBeUndefined()
    expect(c.runs).toEqual([])
    expect(knowledgeContext('p', [a, c], 'Search')).toHaveLength(1)
  } finally {
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
})
it('exports stable scoped definitions without local provenance or runtime evidence', () => {
  const item = claim('private-rev')
  item.sources[0].features = [{ path: ['Search'], relationships: [] }]
  item.runs = [{ id: 'private-run', completedAt: new Date() }]
  const files = portableKnowledge('p', [item])
  expect(files.size).toBe(1)
  expect(packageFiles('test', files).size).toBe(1)
  expect([...files.values()][0]).not.toContain('private-')
  expect([...files.values()][0]).toContain('Search')
  expect(understandingId('p', item)).not.toBe(understandingId('other', item))
  item.statement = 'Browse /Users/person/private'
  expect(() => portableKnowledge('p', [item])).toThrow(/sensitive/)
  expect(knowledgeContext('p', [item], 'Search')).toEqual([])
})

it('groups only explicitly equivalent active behaviors with matching features and preserves both sources', () => {
  const original = claim('a')
  const newer = claim('b', 'Identify a matching post')
  const empty = claim('c', 'No posts match')
  const path = [{ path: ['Explore', 'Search'], relationships: [] }]
  original.sources[0].features = path
  newer.sources[0].features = path
  newer.sources[0].journeyId = 'another'
  const items = [newer, empty, original]
  expect(reconcileBehaviors('p', items)).toHaveLength(3)
  newer.sources[0].equivalentTo = understandingId('p', original)
  expect(reconcileBehaviors('other', items)).toHaveLength(3)
  original.needsReview = true
  expect(reconcileBehaviors('p', items)).toHaveLength(3)
  original.needsReview = false
  original.sources[0].features = [{ path: ['Library'], relationships: [] }]
  expect(reconcileBehaviors('p', items)).toHaveLength(3)
  original.sources[0].features = path
  const grouped = reconcileBehaviors('p', items)
  expect(grouped.map(i => i.statement)).toEqual([empty.statement, original.statement])
  expect(grouped[1].sources.map(s => s.id)).toEqual(['a', 'b'])
  expect(grouped[1].sources[1].originalStatement).toBe(newer.statement)
  expect(original.sources).toHaveLength(1)
  expect(reconcileBehaviors('p', [newer, empty])).toHaveLength(2)
})

it('keeps identical claims, run evidence, agent references and portable files distinct across features', () => {
  const local = claim('a'),
    global = claim('b')
  global.sources[0].journeyId = 'second'
  local.sources[0].features = [{ path: ['Explore', 'Search'], relationships: [] }]
  global.sources[0].features = [{ path: ['Header', 'Search'], relationships: [] }]
  global.sources[0].equivalentTo = understandingId('p', local)
  local.runs = [{ id: 'pass', completedAt: new Date(0), state: 'verified' }]
  global.runs = [{ id: 'failure', completedAt: new Date(1), state: 'regression' }]
  const items = reconcileBehaviors('p', [local, global])
  expect(items.map(i => i.runs.map(r => r.id))).toEqual([['pass'], ['failure']])
  const memory = knowledgeContext('p', items, 'Header search')
  expect(memory.map(m => m.summary.evidence)).toEqual(['Potential regression', 'Verified'])
  expect(new Set(memory.map(m => m.id)).size).toBe(2)
  expect(portableKnowledge('p', items).size).toBe(2)
  global.sources[0].features = local.sources[0].features
  expect(reconcileBehaviors('p', [local, global])).toHaveLength(1)
})
it('rejects shared generic labels, partial overlaps and stale equivalence links', () => {
  const a = claim('a'),
    b = claim('b', 'Find posts')
  b.sources[0].journeyId = 'second'
  const feature = (...path: string[]) => ({ path, relationships: [] })
  for (const paths of [[feature('Search')], [feature('Explore', 'Search'), feature('Global', 'Search')]]) {
    a.sources[0].features = paths
    b.sources[0].features = [paths[0]]
    b.sources[0].equivalentTo = understandingId('p', a)
    expect(reconcileBehaviors('p', [a, b])).toHaveLength(2)
  }
  a.sources[0].features = [feature('Explore', 'Search')]
  b.sources[0].equivalentTo = understandingId('p', a)
  a.sources[0].features = b.sources[0].features = [feature('Global', 'Search')]
  expect(reconcileBehaviors('p', [a, b])).toHaveLength(2)
})

it('merges repeated citations only for the same scenario within a run', () => {
  const a = claim('a')
  const b = claim('b')
  const run = { id: 'group', completedAt: new Date() }
  a.runs = [{ ...run, scenarioIds: ['first'], state: 'unconfirmed' }]
  b.runs = [...a.runs, { ...run, scenarioIds: ['second'], state: 'regression' }]
  const items = reconcileBehaviors('p', [a, b])
  expect(items).toHaveLength(1)
  expect(items[0].runs).toEqual(b.runs)
  expect(knowledgeContext('p', items, 'article')[0].summary.evidence).toBe('Potential regression')
})
