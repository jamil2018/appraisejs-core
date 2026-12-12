import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import {
  notesForProposedChange,
  savedScenarioProposalPayload,
  savedScenarioProposalVersion,
  type SavedScenarioProposalPayload,
  type SaveScenarioProposalRequest,
  type SaveScenarioProposalResponse,
} from '@/lib/repository-collaboration/saved-scenario-proposal'
import { exactScenarioReference, type ScenarioNote } from '@/lib/repository-collaboration/scenario-thread'
import { previewPlaywrightProjectInTransaction } from '@/services/coordinator/playwright-project-export'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { observeScenarioProposal } from './scenario-proposal-preview'
import { scenarioReferences, scenarioRunner, type ScenarioReview } from './scenario-review'

function digest(payload: unknown) {
  return createHash('sha256').update(canonicalContractJson(payload)).digest('hex')
}

function noteLines(review: ScenarioReview, scenario: ScenarioReview['scenarios'][number], note: ScenarioNote) {
  const source = note.source
  if (!source) return []
  const steps = scenario.steps.flatMap(step => step.code)
  const code = source.path === scenario.path ? steps : (scenarioRunner(review, scenario.id)?.code ?? [])
  return code
    .filter(
      line =>
        line.file === source.file &&
        line.hunk === source.hunk &&
        line.side === source.anchor.side &&
        line.line >= source.anchor.line &&
        line.line <= (source.end ?? source.anchor.line),
    )
    .map(({ line, text }) => ({ line, text }))
}

function bindFeedback(review: ScenarioReview, scenario: ScenarioReview['scenarios'][number], notes: ScenarioNote[]) {
  const references = scenarioReferences(review, scenario)
  if (notes.some(note => note.source && !exactScenarioReference(note.source, references))) return null
  return notes.flatMap(note => (note.source ? [{ note: note.id, lines: noteLines(review, scenario, note) }] : []))
}

function sameSelection(input: SaveScenarioProposalRequest) {
  const references = input.notes.flatMap(note => (note.source ? [note.source] : []))
  return canonicalContractJson(references) === canonicalContractJson(input.preview.references)
}

const evidenceIntegrity = z.string().regex(/^[a-f0-9]{64}$/)
const recordEnvelope = z
  .object({
    integrity: evidenceIntegrity,
    payload: savedScenarioProposalPayload,
  })
  .strict()

async function matchingRequest(tx: Prisma.TransactionClient, projectId: string, key: string) {
  const row = await tx.savedScenarioProposal.findUnique({
    where: { targetProjectId_digest: { targetProjectId: projectId, digest: key } },
    select: { id: true, createdAt: true, payloadJson: true },
  })
  return row && verifiedSavedProposal(row, projectId)
}

export async function saveLocalScenarioProposal(
  project: ActiveProjectContext,
  input: SaveScenarioProposalRequest,
): Promise<SaveScenarioProposalResponse> {
  if (project.id !== input.preview.scope.projectId || !sameSelection(input)) return { status: 'invalid' }
  const key = digest({ version: savedScenarioProposalVersion, confirmation: input })
  const existing = await matchingRequest(prisma, project.id, key)
  if (existing) return { status: 'saved', id: existing.id }
  try {
    return await prisma.$transaction(tx => authorizeLocalProposal(tx, project, input, key), { timeout: 20_000 })
  } catch (error) {
    // A concurrent identical confirmation may have committed. Never repeat an uncertain write automatically.
    const concurrent = await matchingRequest(prisma, project.id, key)
    if (concurrent) return { status: 'saved', id: concurrent.id }
    throw error
  }
}

async function authorizeLocalProposal(
  tx: Prisma.TransactionClient,
  project: ActiveProjectContext,
  input: SaveScenarioProposalRequest,
  key: string,
): Promise<SaveScenarioProposalResponse> {
  const registered = await tx.targetProject.findFirst({
    where: {
      id: project.id,
      kind: project.kind,
      canonicalIdentity: project.canonicalIdentity,
      canonicalPath: project.canonicalPath,
    },
    select: { id: true },
  })
  if (!registered) return { status: 'stale' }
  // A database approval update cannot be replayed across this read and insert in the same transaction.
  const observed = await observeScenarioProposal(project, input.preview, id =>
    previewPlaywrightProjectInTransaction(id, tx),
  )
  if (observed.preview.status === 'stale') return { status: 'stale' }
  if (!observed.facts || observed.preview.status !== 'compiled') return { status: 'invalid' }
  const proposal = observed.preview.proposal
  if (canonicalContractJson(proposal) !== canonicalContractJson(input.proposal)) return { status: 'stale' }
  return saveConfirmedFeedback(tx, project.id, input, observed.facts, proposal, key)
}

async function saveConfirmedFeedback(
  tx: Prisma.TransactionClient,
  projectId: string,
  input: SaveScenarioProposalRequest,
  observed: NonNullable<Awaited<ReturnType<typeof observeScenarioProposal>>['facts']>,
  proposal: SavedScenarioProposalPayload['proposal'],
  key: string,
): Promise<SaveScenarioProposalResponse> {
  const { scope } = input.preview
  const scenario = observed.review.scenarios.find(item => item.id === scope.scenarioId)
  if (!scenario) return { status: 'stale' }
  const evidence = bindFeedback(observed.review, scenario, input.notes)
  if (!evidence) return { status: 'invalid' }
  if (input.addressed && !notesForProposedChange(input.notes, proposal).some(note => note.id === input.addressed))
    return { status: 'invalid' }
  const payload = savedScenarioProposalPayload.parse({
    version: savedScenarioProposalVersion,
    title: scenario.title,
    scope,
    ancestry: { gitSnapshot: observed.gitSnapshot, head: observed.head },
    proposal,
    field: observed.field,
    expected: input.preview.edit.expected,
    portableRevisions: observed.portableRevisions,
    notes: input.notes,
    evidence,
    addressed: input.addressed,
  })
  const id = randomUUID()
  const integrity = digest({ id, payload })
  const saved = await tx.savedScenarioProposal.create({
    data: {
      id,
      targetProjectId: projectId,
      scenarioId: scope.scenarioId,
      title: payload.title,
      digest: key,
      payloadJson: JSON.stringify({ integrity, payload }),
    },
    select: { id: true },
  })
  return { status: 'saved', id: saved.id }
}

type SavedProposalRow = { id: string; createdAt: Date; payloadJson: string }

function verifiedSavedProposal(row: SavedProposalRow, projectId: string) {
  try {
    const { payload, integrity } = recordEnvelope.parse(JSON.parse(row.payloadJson))
    if (payload.scope.projectId !== projectId || digest({ id: row.id, payload }) !== integrity) return null
    return { id: row.id, createdAt: row.createdAt, payload }
  } catch {
    return null
  }
}

export async function readSavedScenarioProposal(projectId: string, id: string) {
  const row = await prisma.savedScenarioProposal.findFirst({
    where: { id, targetProjectId: projectId },
    select: { id: true, createdAt: true, payloadJson: true },
  })
  return row && verifiedSavedProposal(row, projectId)
}

export async function recentSavedScenarioProposals(projectId: string) {
  const rows = await prisma.savedScenarioProposal.findMany({
    where: { targetProjectId: projectId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 8,
    select: { id: true, createdAt: true, payloadJson: true },
  })
  return rows.flatMap(row => verifiedSavedProposal(row, projectId) ?? [])
}
