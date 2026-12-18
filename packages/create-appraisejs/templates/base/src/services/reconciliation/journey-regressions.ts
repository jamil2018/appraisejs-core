import { createHash } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { regressionRef, type RegressionPlan } from '@/lib/quality-journey/regression-scope'
import type { QualityJourneyRequirement } from '@/lib/quality-journey/requirement-values'
import { inventory, coverageDecisions } from './coverage-review'
import { readCoverageNotes, normalized } from './feature-knowledge'
import { repository } from './feature-history'
import { words } from './source-terms'

const generic = new Set(
  'test testing tests features feature functionality module project validate verify flow scenario scenarios page app check journey only please can you should behavior users user works working results show include retest regression with using make sure'.split(
    ' ',
  ),
)
const terms = (text: string) => [...words(text)].filter(term => !generic.has(term))
const matches = (phrase: string, scope: Set<string>) => {
  const tokens = terms(phrase)
  return tokens.length > 0 && tokens.every(word => scope.has(word))
}

type Brief = Pick<QualityJourneyRequirement, 'objective' | 'includedScope' | 'excludedScope'>
type Case = Awaited<ReturnType<typeof inventory>>[number]
type Repo = Awaited<ReturnType<typeof repository>>

function eligible(
  c: Case,
  primary: Set<string>,
  scope: Set<string>,
  excluded: string[] | undefined,
  superseded: Set<string>,
) {
  if (primary.has(c.module.id) || matches(c.title, scope) || superseded.has(c.id)) return false
  if (c.suiteNames.some(name => matches(name, scope))) return false
  return !excluded?.some(line => matches(c.module.name, new Set(terms(line))) || matches(c.title, new Set(terms(line))))
}

type PlanningContext = {
  projectId: string
  brief: Brief
  included: string[]
  anchors: Set<string>
  repo: Repo
}

function optionFor(item: Case, signal: ReturnType<Repo['signals']>, context: PlanningContext) {
  const { projectId, brief, included, anchors, repo } = context
  const target = [
    ...terms(item.module.name),
    ...terms(item.title),
    ...item.suiteNames.flatMap(terms),
    ...item.testTerms,
  ].filter(t => !anchors.has(t) && !generic.has(t))
  // The candidate's own baseline remains authoritative after a newer primary-feature run.
  for (const change of [...signal.changes].reverse()) {
    const evidence = change.impact?.evidence
    if (!evidence) continue
    const from = [...anchors].map(t => evidence.get(t)).find(Boolean)
    if (!from) continue
    const to = target
      .map(t => evidence.get(t))
      .find(e => e && e.chain[0] !== from.chain[0] && (e.via === 'dependency' || from.via === 'dependency'))
    if (!to) continue
    const ref = createHash('sha256')
      .update(
        JSON.stringify([
          projectId,
          normalized(brief.objective),
          included.slice().sort(),
          brief.excludedScope?.slice().sort() ?? [],
          item.id,
          item.version,
          repo.identity(item.id),
          change.commit,
          change.path,
          from.chain,
          to.chain,
        ]),
      )
      .digest('hex')
      .slice(0, 24)
    return {
      caseId: item.id,
      module: item.module.name,
      title: item.title,
      commit: change.commit,
      path: change.path,
      from: from.chain,
      to: to.chain,
      scope: 'Regression [regression.' + ref + '] ' + JSON.stringify([item.module.name, item.title]),
    }
  }
  return null
}

async function regressionCandidates(
  db: PrismaClient,
  projectId: string,
  items: Case[],
  scope: Set<string>,
  brief: Brief,
) {
  const { modules } = await readCoverageNotes(db, projectId)
  const primary = new Set([...modules].filter(([alias]) => matches(alias, scope)).map(([, id]) => id))
  for (const item of items) if (matches(item.module.name, scope)) primary.add(item.module.id)
  const anchors = new Set(items.filter(c => primary.has(c.module.id)).flatMap(c => terms(c.module.name)))
  const { superseded } = await coverageDecisions(db, projectId, items)
  const candidates = items.filter(c => eligible(c, primary, scope, brief.excludedScope, superseded))
  return { candidates, anchors: anchors.size ? anchors : scope }
}

function collectOptions(candidates: Case[], context: PlanningContext): RegressionPlan {
  const result: RegressionPlan = { options: [] }
  let partial = false
  for (const item of candidates) {
    const signal = context.repo.signals(item.id)
    if (!signal.head || /partial|excluded|unavailable/i.test(signal.summary)) partial = true
    if (!signal.head || !reviewableText(item.title, 500) || !reviewableText(item.module.name, 200)) continue
    const option = optionFor(item, signal, context)
    if (option) result.options.push(option)
  }
  result.options.sort(
    (a, b) => a.module.localeCompare(b.module) || a.title.localeCompare(b.title) || a.caseId.localeCompare(b.caseId),
  )
  if (partial) result.notice = 'Some tests lack a verified revision or complete dependency history.'
  return result
}

export async function journeyRegressions(
  projectId: string,
  brief: Brief,
  db: PrismaClient = prisma,
): Promise<RegressionPlan> {
  const empty: RegressionPlan = { options: [] }
  const included = brief.includedScope?.filter(line => !regressionRef(line)) ?? []
  const scope = new Set(terms([brief.objective, ...included].join(' ')))
  if (!scope.size) return empty
  const project = await db.targetProject.findUniqueOrThrow({
    where: { id: projectId },
    select: { kind: true, canonicalPath: true },
  })
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) return empty
  const items = await inventory(db, projectId)
  if (!items.length) return empty
  const { candidates, anchors } = await regressionCandidates(db, projectId, items, scope, brief)
  if (!candidates.length) return empty
  const repo = await repository(db, projectId, new Set(candidates.map(c => c.id)))
  if (!repo.head) return { options: [], notice: 'Local Git history unavailable. No extra tests added.' }
  const result = collectOptions(candidates, { projectId, brief, included, anchors, repo })
  await repo.recheck(db)
  await repo.checkHead()
  return result
}

export async function currentRegressionScope(projectId: string, brief: Partial<Brief>, db: PrismaClient = prisma) {
  const selected = brief.includedScope?.filter(line => regressionRef(line))
  if (!selected?.length) return true
  if (!brief.objective) return false
  const { options } = await journeyRegressions(projectId, { ...brief, objective: brief.objective }, db)
  return selected.every(line => options.some(option => option.scope === line))
}
