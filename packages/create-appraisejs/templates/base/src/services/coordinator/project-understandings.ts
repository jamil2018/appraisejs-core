import { evidenceLabels, evidenceState, newestEvidence } from '@/lib/quality-journey/understanding-evidence'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { featurePathSchema, featureRelationSchema } from '@/lib/quality-journey/discovery-contracts'
import type { KnowledgeItem } from './project-knowledge-service'

const classification = z.array(
  z.strictObject({
    path: featurePathSchema,
    relationships: z.array(z.strictObject({ kind: featureRelationSchema, path: featurePathSchema })),
  }),
)
type Source = KnowledgeItem['sources'][number]
const key = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export function claimId(project: string, item: Pick<KnowledgeItem, 'statement' | 'kind' | 'route'>) {
  return key([project, item.kind, item.route ?? null, item.statement.trim().replace(/\s+/gu, ' ')])
}
// Raw statement IDs remain stable for stored source versions. Agent references
// and portable entries identify the classified behavior, not the wording alone.
function featureScope(source: Pick<Source, 'features'>) {
  return [
    ...new Set(source.features?.map(f => JSON.stringify(f.path.map(part => part.trim().toLowerCase()))) ?? []),
  ].sort()
}
function qualified(source: Pick<Source, 'features'>) {
  return source.features?.length === 1 && source.features[0].path.length >= 2
}
export function sameBehaviorScope(item: KnowledgeItem, source: Pick<Source, 'features'>) {
  if (item.kind !== 'behavior' || item.needsReview || !qualified(source) || !item.sources.length) return false
  const [scope] = featureScope(source)
  return item.sources.every(other => qualified(other) && featureScope(other)[0] === scope)
}
export function understandingId(project: string, item: KnowledgeItem) {
  const id = claimId(project, item)
  const source = item.sources[0]
  if (!source) return id
  const paths = featureScope(source)
  if (item.kind === 'behavior' && !qualified(source)) return key([id, paths, source.journeyId, source.anchor])
  return paths.length ? key([id, paths]) : id
}
function sourceId(id: string, s: Source) {
  return key([id, s.journeyId, s.id, s.discoveryId ?? null, s.anchor])
}

// Only reviewed classification metadata is editable. Compare the exact stored
// assignment so a correction cannot clobber newer work or drop relationships.
export async function reclassifyBehavior(
  tx: Prisma.TransactionClient,
  targetProjectId: string,
  sourceId: string,
  from: string[],
  to: string[],
  label: string,
) {
  const before = featurePathSchema.parse(from)
  const after = featurePathSchema.parse(to)
  const title = z.string().trim().min(1).max(48).parse(label)
  if (!shareableKnowledge(JSON.stringify([after, title]))) throw new Error('Unsafe classification.')
  const row = await tx.understandingSource.findFirst({
    where: { id: sourceId, targetProjectId, discoveryId: { not: null }, understanding: { kind: 'behavior' } },
  })
  if (!row) throw new Error('Unknown behavior source.')
  const features = classification.parse(JSON.parse(row.featuresJson))
  if (features.length !== 1 || JSON.stringify(features[0].path) !== JSON.stringify(before))
    throw new Error('Behavior classification changed.')
  const update = await tx.understandingSource.updateMany({
    where: { id: sourceId, targetProjectId, featuresJson: row.featuresJson, label: row.label },
    data: { label: title, featuresJson: JSON.stringify([{ ...features[0], path: after }]) },
  })
  if (update.count !== 1) throw new Error('Behavior classification changed.')
}

// Source versions are append-only. Replays never replace a reviewed classification.
export async function persistKnowledge(tx: Prisma.TransactionClient, targetProjectId: string, items: KnowledgeItem[]) {
  if (!items.length) return
  const claims = items.map(item => ({
    id: claimId(targetProjectId, item),
    targetProjectId,
    statement: item.statement,
    route: item.route,
    kind: item.kind,
  }))
  const bindings = items.flatMap((item, i) =>
    item.sources.map(source => ({
      id: sourceId(claims[i].id, source),
      targetProjectId,
      understandingId: claims[i].id,
      journeyId: source.journeyId,
      analysisId: source.id,
      discoveryId: source.discoveryId,
      anchor: source.anchor,
      label: item.label,
      featuresJson: JSON.stringify(classification.parse(source.features ?? [])),
    })),
  )
  const known = new Set(
    (
      await tx.projectUnderstanding.findMany({
        where: { targetProjectId, id: { in: claims.map(c => c.id) } },
        select: { id: true },
      })
    ).map(c => c.id),
  )
  const saved = new Set(
    (
      await tx.understandingSource.findMany({
        where: { targetProjectId, id: { in: bindings.map(b => b.id) } },
        select: { id: true },
      })
    ).map(b => b.id),
  )
  await tx.projectUnderstanding.createMany({
    data: [...new Map(claims.filter(c => !known.has(c.id)).map(c => [c.id, c])).values()],
  })
  await tx.understandingSource.createMany({
    data: [...new Map(bindings.filter(b => !saved.has(b.id)).map(b => [b.id, b])).values()],
  })
}

// Keep current approval and run verification authoritative even for historical knowledge.
export async function applyKnowledge(tx: Prisma.TransactionClient, targetProjectId: string, items: KnowledgeItem[]) {
  const rows = await tx.understandingSource.findMany({
    where: { targetProjectId },
    include: { understanding: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
  })
  const byId = new Map(rows.map(r => [r.id, r]))
  const previous = new Map<string, (typeof rows)[number]>()
  const changed = new Set<string>()
  const anchors = new Map<string, string>()
  for (const row of rows) {
    const anchor = JSON.stringify([row.journeyId, row.anchor])
    if (row.anchor.startsWith('requirement-') && anchors.has(anchor) && anchors.get(anchor) !== row.understandingId)
      changed.add(anchor)
    anchors.set(anchor, row.understandingId)
    const history = key([row.understandingId, row.journeyId, row.anchor])
    if (row.featuresJson !== '[]' && !previous.has(history)) previous.set(history, row)
  }
  for (const item of items) {
    const id = claimId(targetProjectId, item)
    for (const source of item.sources) {
      const current = byId.get(sourceId(id, source))
      if (current) {
        const claim = current.understanding
        if (
          claim.targetProjectId !== targetProjectId ||
          claim.kind !== item.kind ||
          claim.statement !== item.statement ||
          (claim.route ?? undefined) !== item.route
        )
          throw new Error('Stored understanding does not match its source.')
        item.statement = claim.statement
      }
      if (changed.has(JSON.stringify([source.journeyId, source.anchor]))) item.needsReview = true
      const saved =
        current?.featuresJson && current.featuresJson !== '[]'
          ? current
          : previous.get(key([id, source.journeyId, source.anchor]))
      if (!saved) continue
      if (current === saved || !source.features?.length) {
        source.features = classification.parse(JSON.parse(saved.featuresJson))
        item.label ??= saved.label ?? undefined
      }
    }
  }
}

export function shareableKnowledge(text: string) {
  return (
    reviewableText(text, 1_000_000) &&
    !/(?:\b(?:localhost|127\.0\.0\.1|file:\/\/)|\b(?:password|secret|bearer|api[-_ ]?key|token)\b|[\w.+-]+@[\w.-]+\.\w+|https?:\/\/[^\s"]+[?#]|\/(?:home|Users|private|var)\/|[A-Za-z]:\\)/i.test(
      text,
    )
  )
}
export function knowledgeContext(projectId: string, items: KnowledgeItem[], objective: string) {
  const terms = new Set(objective.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))
  const overview = /\b(overview|understandings|knowledge|what (?:do we|do you|is) know|known behavior)\b/i.test(
    objective,
  )
  for (const word of 'the and for can with from this that what how when should visitor user test check page project feature features behavior'.split(
    ' ',
  ))
    terms.delete(word)
  return items
    .filter(item => !item.needsReview)
    .flatMap(item => {
      const features = Array.from(
        new Set(item.sources.flatMap(s => s.features?.map(f => f.path.join(' / ')) ?? [])),
      ).slice(0, 4)
      const relationships = [
        ...new Set(
          item.sources.flatMap(
            source =>
              source.features?.flatMap(feature =>
                feature.relationships.map(link =>
                  [feature.path.join(' / '), link.kind, link.path.join(' / ')].join(' '),
                ),
              ) ?? [],
          ),
        ),
      ].slice(0, 3)
      const investigation = newestEvidence(item.runs)[0]?.investigation
      const investigationSource = item.sources.find(source => source.investigation)?.investigation
      const summary = {
        ...(investigation && { investigation: investigation.summary }),
        ...(investigationSource && { observedConfidence: investigationSource.confidence }),
        features,
        statement: item.statement,
        ...(item.label && { label: item.label }),
        ...(item.runs.length && { evidence: evidenceLabels[evidenceState(item)] }),
        kind: item.kind,
        ...(relationships.length && { relationships }),
      }
      const text = JSON.stringify(summary)
      if (!shareableKnowledge(text) || text.length > 600) return []
      const featureTerms = new Set(
        features
          .join(' ')
          .toLowerCase()
          .match(/[\p{L}\p{N}]{3,}/gu),
      )
      const score = [
        ...new Set(
          [item.statement, item.label, ...features, ...relationships]
            .join(' ')
            .toLowerCase()
            .match(/[\p{L}\p{N}]{3,}/gu),
        ),
      ].reduce((score, term) => score + (terms.has(term) ? (featureTerms.has(term) ? 3 : 1) : 0), 0)
      if (!score && !overview) return []
      return [{ id: understandingId(projectId, item), summary, score }]
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 24)
}

// Preserve immutable claims. Only active Scout evidence can group two statements for display and retrieval.
export function reconcileBehaviors(projectId: string, items: KnowledgeItem[]) {
  const byId = new Map<string, KnowledgeItem>()
  for (const item of items) {
    const id = understandingId(projectId, item)
    const prior = byId.get(id)
    if (!prior) {
      byId.set(id, { ...item, sources: [...item.sources], runs: [...item.runs] })
      continue
    }
    if (item.needsReview) prior.needsReview = true
    prior.label ??= item.label
    for (const source of item.sources)
      if (
        !prior.sources.some(s => s.id === source.id && s.anchor === source.anchor && s.journeyId === source.journeyId)
      )
        prior.sources.push(source)
    for (const run of item.runs)
      if (!prior.runs.some(r => r.id === run.id && r.scenarioIds?.[0] === run.scenarioIds?.[0])) prior.runs.push(run)
  }
  const links = new Map<string, string>()
  for (const [id, item] of byId) {
    if (item.kind !== 'behavior' || item.needsReview) continue
    const targets = new Set(item.sources.map(s => s.equivalentTo).filter((v): v is string => !!v))
    if (targets.size !== 1) continue
    const [key] = targets
    const target = byId.get(key)
    if (!target || target.kind !== 'behavior' || target.needsReview || key === id) continue
    if (
      item.sources.every(s => sameBehaviorScope(target, s)) &&
      target.sources.every(old => item.sources.every(s => old.journeyId !== s.journeyId))
    )
      links.set(id, key)
  }
  for (const [id, key] of links) {
    // Do not infer transitive equivalence or collapse cycles.
    if (links.has(key)) continue
    const current = byId.get(key)!
    const target = { ...current, sources: [...current.sources], runs: [...current.runs] }
    const alias = byId.get(id)!
    target.sources.push(...alias.sources.map(source => ({ ...source, originalStatement: alias.statement })))
    byId.set(key, target)
    for (const run of alias.runs)
      if (!target.runs.some(r => r.id === run.id && r.scenarioIds?.[0] === run.scenarioIds?.[0])) target.runs.push(run)
    byId.delete(id)
  }
  return [...byId.values()]
}
