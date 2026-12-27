import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import {
  compilePortableLocalHelperPreview,
  compilePortablePlaywrightPlan,
  nativeOperation,
} from '@/lib/native-compiler/compiler'
import { eligibleExpectedValue } from '@/lib/repository-collaboration/scenario-proposal-expected'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import {
  playwrightExportDirectory,
  playwrightManifestPath,
  playwrightRunnerPath,
} from '@/lib/project-export/playwright-project'
import { previewPlaywrightProjectInTransaction } from '@/services/coordinator/playwright-project-export'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readLocalReviewWithExport, type LocalExportObservation } from './local-code-review'
import { bindScenarioReview } from './scenario-review'

type Export = Omit<Awaited<ReturnType<typeof previewPlaywrightProjectInTransaction>>, 'leftOut'>
type View = 'working' | 'staged'
const hash = (value: unknown) => createHash('sha256').update(canonicalContractJson(value)).digest('hex')
const revision = z.string().regex(/^[0-9a-f]{64}$/)
export const keepHelperRequest = z
  .object({
    view: z.enum(['working', 'staged']),
    revision,
    previewHash: revision,
  })
  .strict()

const sources = z.array(
  z.object({
    scenarioRevisionId: z.string(),
    source: z.string().regex(/^scenarios\/[0-9]{3}\.cjs$/),
  }),
)

function localDiff(before: string, after: string) {
  const original = before.split('\n')
  const candidate = after.split('\n')
  const first = candidate.indexOf('  { // Scenario-local helper: Verify route and title')
  const last = candidate.indexOf('  } // End scenario-local helper')
  if (first < 1 || last <= first) throw new Error('Compiler did not return an exact local helper preview.')
  const edits = [
    { line: first + 1, text: candidate[first] },
    { line: last + 1, text: candidate[last] },
  ]
  const retained = candidate.filter((_, index) => index !== first && index !== last)
  if (retained.join('\n') !== before) throw new Error('Local helper preview changed an approved operation.')
  return { edits, context: original.slice(first, last - 1) }
}

const gitBlob = (source: string) =>
  createHash('sha1')
    .update('blob ' + Buffer.byteLength(source) + '\0')
    .update(source)
    .digest('hex')

function exactPortableMember(
  exported: Export,
  entry: z.infer<typeof sources>[number],
  observation: LocalExportObservation,
) {
  const id = entry.scenarioRevisionId
  const plan = exported.plans.get(id)
  const scenario = exported.scenarios.find(item => item.scenarioRevisionId === id)
  const contentHash = exported.approvedContentHashes.get(id)
  const path = playwrightExportDirectory + '/' + entry.source
  const original = exported.files.get(path)
  if (!scenario || !contentHash || !original || !plan || observation.objects.get(path)?.[1] !== gitBlob(original))
    return null
  const compiled = compilePortablePlaywrightPlan(plan)
  if (compiled.source !== original) return null
  return { id, path, contentHash, scenario, original, plan, compiled }
}

function routeAndTitle(member: NonNullable<ReturnType<typeof exactPortableMember>>) {
  const { id, path, contentHash, scenario, original, plan, compiled } = member
  if (
    plan.length === 2 &&
    plan[0].operationId === nativeOperation.navigate &&
    plan[1].operationId === nativeOperation.title
  )
    return { status: 'unrelated' as const }
  if (
    plan.map(step => step.operationId).join(',') !==
    [nativeOperation.navigate, nativeOperation.urlContains, nativeOperation.title].join(',')
  )
    return { status: 'unsupported' as const }
  const route = plan[1].inputs.expected
  const title = plan[2].inputs.expected
  if (
    typeof route !== 'string' ||
    !eligibleExpectedValue('route', route) ||
    typeof title !== 'string' ||
    !eligibleExpectedValue('title', title)
  )
    return { status: 'unsupported' as const }
  const candidate = compilePortableLocalHelperPreview(plan)
  return {
    status: 'verified' as const,
    consumer: {
      id,
      path,
      contentHash,
      title: reviewableText(scenario.title, 200) ? scenario.title : 'Scenario',
      input: { route, title },
      before: compiled.sourceHash,
      after: candidate.sourceHash,
      diff: localDiff(original, candidate.source),
    },
  }
}

function verifiedConsumers(exported: Export, observation: LocalExportObservation) {
  const manifest = exported.files.get(playwrightManifestPath)
  const runner = exported.files.get(playwrightRunnerPath)
  if (
    !manifest ||
    observation.manifest[1] !== gitBlob(manifest) ||
    !runner ||
    observation.objects.get(playwrightRunnerPath)?.[1] !== gitBlob(runner)
  )
    return null
  const entries = sources.parse(JSON.parse(manifest).scenarios)
  if (
    entries.length !== exported.scenarios.length ||
    new Set(entries.map(item => item.scenarioRevisionId)).size !== entries.length ||
    new Set(entries.map(item => item.source)).size !== entries.length
  )
    return null
  const members = entries.map(entry => exactPortableMember(exported, entry, observation))
  if (!members.every(member => member !== null)) return null
  const eligible = members.map(routeAndTitle)
  if (eligible.some(item => item.status === 'unsupported')) return null
  return eligible.flatMap(item => (item.status === 'verified' ? [item.consumer] : []))
}

/** A single bounded proposal is derived from the complete pinned export, never from names or raw source edits. */
export function deriveHelperReview(
  projectId: string,
  snapshot: string,
  exported: Export,
  observation: LocalExportObservation,
) {
  const consumers = verifiedConsumers(exported, observation)
  if (!consumers || consumers.length < 2) return null
  const identities = consumers.map(({ id, contentHash, path, before }) => ({ id, contentHash, path, before }))
  return {
    revision: hash({ version: 1, projectId, snapshot, consumers: identities }),
    previewHash: hash(consumers.map(({ id, path, after }) => ({ id, path, after }))),
    consumers,
  }
}

function exportObjectSeal(observation: LocalExportObservation) {
  return hash([...observation.objects.entries()].sort(([left], [right]) => left.localeCompare(right)))
}

async function loadReviewedHelper(project: ActiveProjectContext, view: View, tx: Prisma.TransactionClient) {
  const observed = await readLocalReviewWithExport(project, view)
  if (!observed) return null
  const raw = { snapshot: observed.snapshot, review: null, helper: null }
  if (!observed.observation.manifest.some(Boolean)) return raw
  const exported = await previewPlaywrightProjectInTransaction(project.id, tx).catch(() => null)
  if (!exported) return raw
  const review = bindScenarioReview(observed.snapshot, observed.observation, exported)
  if (!review) return raw
  let helper
  try {
    helper = deriveHelperReview(project.id, review.revision, exported, observed.observation)
  } catch {
    helper = null
  }
  const decision = helper
    ? await tx.scenarioHelperReviewDecision.findUnique({
        where: { targetProjectId_revision: { targetProjectId: project.id, revision: helper.revision } },
      })
    : null
  return {
    snapshot: observed.snapshot,
    review,
    objectSeal: exportObjectSeal(observed.observation),
    helper: helper && {
      ...helper,
      status: !decision
        ? ('unresolved' as const)
        : decision.previewHash === helper.previewHash
          ? ('local' as const)
          : ('unavailable' as const),
    },
  }
}

export type HelperReview = NonNullable<NonNullable<Awaited<ReturnType<typeof loadReviewedHelper>>>['helper']>

export async function readHelperScenarioReview(project: ActiveProjectContext, view: View) {
  return prisma.$transaction(tx => loadReviewedHelper(project, view, tx), { timeout: 15_000 })
}

export async function keepScenarioHelperLocal(project: ActiveProjectContext, input: z.infer<typeof keepHelperRequest>) {
  try {
    return await prisma.$transaction(
      async tx => {
        const registered = await tx.targetProject.findFirst({
          where: {
            id: project.id,
            kind: project.kind,
            canonicalPath: project.canonicalPath,
            canonicalIdentity: project.canonicalIdentity,
          },
          select: { id: true },
        })
        if (!registered) return { status: 'stale' } as const
        const current = await loadReviewedHelper(project, input.view, tx)
        if (!current?.helper) return { status: 'stale' } as const
        const proposal = current.helper
        if (proposal.revision !== input.revision || proposal.previewHash !== input.previewHash)
          return { status: 'stale' } as const
        if (proposal.status === 'unavailable') return { status: 'unavailable' } as const
        if (proposal.status === 'unresolved') {
          const latest = await readLocalReviewWithExport(project, input.view)
          if (
            !latest ||
            latest.snapshot.revision !== current.snapshot.revision ||
            exportObjectSeal(latest.observation) !== current.objectSeal
          )
            return { status: 'stale' } as const
          await tx.scenarioHelperReviewDecision.create({
            data: { targetProjectId: project.id, revision: proposal.revision, previewHash: proposal.previewHash },
          })
        }
        return { status: 'local' } as const
      },
      { timeout: 15_000 },
    )
  } catch {
    // An identical attempt may have committed, including concurrent duplicate confirmations.
    const current = await readHelperScenarioReview(project, input.view).catch(() => null)
    const helper = current?.helper
    if (helper?.revision === input.revision && helper.previewHash === input.previewHash && helper.status === 'local')
      return { status: 'local' } as const
    return { status: 'unavailable' } as const
  }
}
